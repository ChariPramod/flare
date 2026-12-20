use crate::transports::{Instance, Settings};
use chrono::{DateTime, Duration, Utc};
use flare_core::{Tenant, config::Config, db::Tx, dns::Dns};
use serde::Deserialize;
use serde_json::Value;
use uuid::Uuid;

const FRESH_HOURS: i64 = 24;

#[derive(Clone, Debug, sqlx::FromRow)]
pub struct Domain {
    pub name: String,
    pub status: String,
    pub sending: bool,
    pub enforce_tls: bool,
    pub checked_at: Option<DateTime<Utc>>,
    pub records: Value,
    pub dmarc_evidence: Value,
    pub dkim_selector: String,
    pub dkim_public: String,
    pub dkim_private_cipher: String,
    pub return_path: Option<String>,
}

#[derive(Clone, Debug, sqlx::FromRow)]
pub struct Proof {
    pub transport_instance: String,
    pub evidence: Value,
    pub config_fingerprint: String,
    pub revoked_at: Option<DateTime<Utc>>,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
enum Alignment {
    #[serde(rename = "r")]
    Relaxed,
    #[serde(rename = "s")]
    Strict,
}

#[derive(Debug, Deserialize)]
struct Dmarc {
    status: String,
    record_domain: String,
    checked_at: DateTime<Utc>,
    policy: Option<String>,
    adkim: Option<Alignment>,
    aspf: Option<Alignment>,
    inherited: bool,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct SesIdentity {
    identity_verified: bool,
    mail_from_domain: String,
    status: String,
    behavior_on_mx_failure: String,
    checked_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct Evidence {
    kind: String,
    provenance: String,
    transport_instance: String,
    proof_reference: String,
    checked_at: DateTime<Utc>,
    header_from_domain: String,
    dkim_domain: String,
    dkim_pass: bool,
    mail_from_domain: String,
    spf_pass: bool,
    dmarc_pass: bool,
    ses: Option<SesIdentity>,
}

fn is_fresh(checked_at: DateTime<Utc>, now: DateTime<Utc>) -> bool {
    checked_at <= now && now - checked_at < Duration::hours(FRESH_HOURS)
}

fn normal(name: &str) -> String {
    name.trim_end_matches('.').to_ascii_lowercase()
}

fn organization(name: &str) -> Option<String> {
    psl::domain_str(&normal(name)).map(str::to_owned)
}

fn aligned(author: &str, authenticated: &str, mode: Alignment) -> bool {
    let (author, authenticated) = (normal(author), normal(authenticated));
    author == authenticated
        || (mode == Alignment::Relaxed
            && organization(&author).is_some()
            && organization(&author) == organization(&authenticated))
}

impl Domain {
    pub fn is_usable(&self) -> bool {
        self.status == "verified" && self.sending
    }

    pub fn has_verified(&self, purpose: &str) -> bool {
        self.has_record(|record| record["purpose"] == purpose)
    }

    pub fn return_host(&self, config: &Config) -> Option<String> {
        if self.has_verified("return_path") {
            let prefix = self
                .return_path
                .as_ref()
                .unwrap_or(&config.return_path_prefix);
            return Some(format!("{prefix}.{}", self.name));
        }
        config
            .helo_name
            .contains('.')
            .then(|| config.helo_name.clone())
    }

    fn has_record(&self, matches: impl Fn(&Value) -> bool) -> bool {
        self.records.as_array().is_some_and(|records| {
            records
                .iter()
                .any(|record| record["status"] == "verified" && matches(record))
        })
    }
}

pub struct Sender {
    pub domain: Domain,
    production: bool,
    proofs: Vec<Proof>,
}

impl Sender {
    pub async fn load(tx: &mut Tx, tenant: Tenant, domain_id: Uuid) -> sqlx::Result<Option<Self>> {
        let domain: Option<Domain> = sqlx::query_as(
            "select name, status, sending, enforce_tls, checked_at, records, dmarc_evidence,
                dkim_selector, dkim_public, dkim_private_cipher, return_path
             from domains where id = $1 for share",
        )
        .bind(domain_id)
        .fetch_optional(&mut **tx)
        .await?;
        let Some(domain) = domain else {
            return Ok(None);
        };
        let production: bool = sqlx::query_scalar(
            "select exists(select 1 from environments where id = $1 and name = 'Production')",
        )
        .bind(tenant.environment_id)
        .fetch_one(&mut **tx)
        .await?;
        let proofs = if production {
            sqlx::query_as(
                "select transport_instance, evidence, config_fingerprint, revoked_at
                 from domain_transport_readiness where domain_id = $1",
            )
            .bind(domain_id)
            .fetch_all(&mut **tx)
            .await?
        } else {
            Vec::new()
        };
        Ok(Some(Self {
            domain,
            production,
            proofs,
        }))
    }

    pub fn blocker(
        &self,
        config: &Config,
        instance: &Instance,
        now: DateTime<Utc>,
    ) -> Option<&'static str> {
        if !self.domain.is_usable() {
            return Some("domain_unverified");
        }
        if !self.production || matches!(instance.settings, Settings::Direct(_)) {
            return None;
        }
        let identity = &instance.identity;
        let proof = self
            .proofs
            .iter()
            .find(|proof| proof.transport_instance == identity.id);
        provider_blocker(
            config,
            &self.domain,
            &identity.kind,
            (&identity.id, &identity.config_fingerprint),
            proof,
            now,
        )
    }
}

fn provider_blocker(
    config: &Config,
    domain: &Domain,
    kind: &str,
    identity: (&str, &str),
    proof: Option<&Proof>,
    now: DateTime<Utc>,
) -> Option<&'static str> {
    let (instance, fingerprint) = identity;
    if !domain.checked_at.is_some_and(|at| is_fresh(at, now)) {
        return Some("dns_evidence_stale");
    }
    if !domain.has_verified("dkim") {
        return Some("dkim_dns_unverified");
    }
    let Some(dmarc) = serde_json::from_value::<Dmarc>(domain.dmarc_evidence.clone())
        .ok()
        .filter(|dmarc| dmarc.status == "verified" && dmarc.policy.is_some())
    else {
        return Some("dmarc_unverified");
    };
    if !is_fresh(dmarc.checked_at, now) {
        return Some("dmarc_evidence_stale");
    }
    let expected = if dmarc.inherited {
        organization(&domain.name)
    } else {
        Some(normal(&domain.name))
    };
    if Some(normal(&dmarc.record_domain)) != expected {
        return Some("dmarc_evidence_mismatch");
    }
    let Some(proof) = proof else {
        return Some("transport_evidence_missing");
    };
    if proof.revoked_at.is_some() {
        return Some("transport_evidence_revoked");
    }
    if proof.config_fingerprint != fingerprint {
        return Some("transport_evidence_configuration_changed");
    }
    let Some(evidence) = serde_json::from_value::<Evidence>(proof.evidence.clone())
        .ok()
        .filter(|evidence| {
            evidence.kind == "received_headers"
                && evidence.provenance == "operator_attested_receiver_headers"
                && !evidence.proof_reference.is_empty()
        })
    else {
        return Some("transport_evidence_missing");
    };
    header_blocker(domain, &dmarc, &evidence, instance, now)
        .or_else(|| provider_dns_blocker(config, domain, kind, &evidence, now))
}

fn header_blocker(
    domain: &Domain,
    dmarc: &Dmarc,
    evidence: &Evidence,
    instance: &str,
    now: DateTime<Utc>,
) -> Option<&'static str> {
    let mode = |mode: Option<Alignment>| mode.unwrap_or(Alignment::Relaxed);
    let dkim_aligned = aligned(&domain.name, &evidence.dkim_domain, mode(dmarc.adkim));
    let spf_aligned = aligned(&domain.name, &evidence.mail_from_domain, mode(dmarc.aspf));
    [
        (
            evidence.transport_instance != instance,
            "transport_evidence_mismatch",
        ),
        (
            !is_fresh(evidence.checked_at, now),
            "transport_evidence_stale",
        ),
        (
            normal(&evidence.header_from_domain) != normal(&domain.name),
            "sender_evidence_mismatch",
        ),
        (!evidence.dkim_pass, "dkim_not_passing"),
        (!evidence.spf_pass, "spf_not_passing"),
        (!evidence.dmarc_pass, "dmarc_not_passing"),
        (!dkim_aligned && !spf_aligned, "dmarc_unaligned"),
    ]
    .into_iter()
    .find_map(|(failed, blocker)| failed.then_some(blocker))
}

fn provider_dns_blocker(
    config: &Config,
    domain: &Domain,
    kind: &str,
    evidence: &Evidence,
    now: DateTime<Utc>,
) -> Option<&'static str> {
    let name = normal(&domain.name);
    let setting = |names: &[&str], default: &str| {
        names
            .iter()
            .find_map(|name| config.env.get(*name).filter(|value| !value.is_empty()))
            .map_or_else(|| default.to_owned(), |value| normal(value))
    };
    match kind {
        "postal" => {
            let expected = format!("{}.{name}", setting(&["POSTAL_RETURN_PATH_PREFIX"], "psrp"));
            let target = setting(
                &["POSTAL_RETURN_PATH", "POSTAL_HOSTNAME"],
                "postal.localhost",
            );
            let text =
                |record: &Value, field: &str| normal(record[field].as_str().unwrap_or_default());
            if !domain
                .has_record(|record| record["purpose"] == "spf" && text(record, "name") == name)
            {
                return Some("postal_spf_unverified");
            }
            if normal(&evidence.mail_from_domain) != expected {
                return Some("postal_return_path_mismatch");
            }
            let return_path = domain.has_record(|record| {
                record["purpose"] == "return_path"
                    && record["type"] == "CNAME"
                    && text(record, "name") == expected
                    && text(record, "value") == target
            });
            (!return_path).then_some("postal_return_path_unverified")
        }
        "ses" => {
            let verified = evidence.ses.as_ref().is_some_and(|ses| {
                ses.identity_verified
                    && ses.status == "SUCCESS"
                    && ses.behavior_on_mx_failure == "REJECT_MESSAGE"
                    && ses.mail_from_domain == evidence.mail_from_domain
                    && is_fresh(ses.checked_at, now)
            });
            if !verified {
                return Some("ses_mail_from_unverified");
            }
            let inside = normal(&evidence.mail_from_domain).ends_with(&format!(".{name}"));
            (!inside).then_some("ses_mail_from_mismatch")
        }
        "smtp" => None,
        _ => Some("transport_unsupported"),
    }
}

fn tag<'a>(record: &'a str, name: &str) -> Option<&'a str> {
    record.split(';').find_map(|part| {
        let (key, value) = part.split_once('=')?;
        key.trim().eq_ignore_ascii_case(name).then(|| value.trim())
    })
}

pub async fn dns_blocker(
    dns: &dyn Dns,
    domain: &Domain,
    mail_from: &str,
    sources: &[std::net::IpAddr],
) -> anyhow::Result<Option<&'static str>> {
    let name = format!("{}._domainkey.{}", domain.dkim_selector, domain.name);
    let published = dns.txt(&name).await?.iter().any(|record| {
        tag(record, "p")
            .is_some_and(|key| key.split_whitespace().collect::<String>() == domain.dkim_public)
    });
    if !published {
        return Ok(Some("dkim_dns_unverified"));
    }
    if !has_dmarc(dns, &domain.name).await? {
        return Ok(Some("dmarc_unverified"));
    }
    for source in sources {
        if !crate::spf::passes(dns, mail_from, *source).await? {
            return Ok(Some("spf_not_passing"));
        }
    }
    Ok(None)
}

async fn has_dmarc(dns: &dyn Dns, name: &str) -> anyhow::Result<bool> {
    let mut candidates = vec![normal(name)];
    candidates.extend(organization(name).filter(|parent| *parent != candidates[0]));
    for candidate in candidates {
        let records = dns.txt(&format!("_dmarc.{candidate}")).await?;
        let mut policies = records
            .iter()
            .filter(|record| tag(record, "v") == Some("DMARC1"));
        if let Some(policy) = policies.next() {
            let valid = matches!(tag(policy, "p"), Some("none" | "quarantine" | "reject"));
            return Ok(valid && policies.next().is_none());
        }
    }
    Ok(false)
}
