use crate::transports::{Instance, Settings};
use chrono::{DateTime, Duration, Utc};
use flare_core::{Tenant, config::Config, db::Tx, dns::Dns};
use serde::{Deserialize, Serialize};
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

    pub fn new(domain: Domain, production: bool, proofs: Vec<Proof>) -> Self {
        Self {
            domain,
            production,
            proofs,
        }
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
        self.assess(config, instance, now).blockers.first().copied()
    }

    pub fn assess(&self, config: &Config, instance: &Instance, now: DateTime<Utc>) -> Assessment {
        let mut found = Assessment::default();
        found.block(self.domain.status != "verified", "domain_unverified");
        found.block(!self.domain.sending, "sending_disabled");
        if self.production && !matches!(instance.settings, Settings::Direct(_)) {
            let identity = &instance.identity;
            let proof = self
                .proofs
                .iter()
                .find(|proof| proof.transport_instance == identity.id);
            found.check_provider(
                config,
                &self.domain,
                &identity.kind,
                (&identity.id, &identity.config_fingerprint),
                proof,
                now,
            );
        }
        found.ready = found.blockers.is_empty();
        found
    }

    pub fn assess_unavailable(
        &self,
        config: &Config,
        proof: &Proof,
        now: DateTime<Utc>,
    ) -> Assessment {
        let mut found = Assessment::default();
        found.block(self.domain.status != "verified", "domain_unverified");
        found.block(!self.domain.sending, "sending_disabled");
        let identity = (
            proof.transport_instance.as_str(),
            proof.config_fingerprint.as_str(),
        );
        found.check_provider(config, &self.domain, "unknown", identity, Some(proof), now);
        found.block(true, "transport_unavailable");
        found
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct Assessment {
    pub ready: bool,
    pub blockers: Vec<&'static str>,
    pub dkim_aligned: Option<bool>,
    pub spf_aligned: Option<bool>,
}

fn attested(proof: &Proof) -> Option<Evidence> {
    serde_json::from_value::<Evidence>(proof.evidence.clone())
        .ok()
        .filter(|evidence| {
            evidence.kind == "received_headers"
                && evidence.provenance == "operator_attested_receiver_headers"
                && !evidence.proof_reference.is_empty()
        })
}

impl Assessment {
    fn block(&mut self, failed: bool, blocker: &'static str) {
        if failed {
            self.blockers.push(blocker);
        }
    }

    fn check_provider(
        &mut self,
        config: &Config,
        domain: &Domain,
        kind: &str,
        identity: (&str, &str),
        proof: Option<&Proof>,
        now: DateTime<Utc>,
    ) {
        let (instance, fingerprint) = identity;
        self.block(
            !domain.checked_at.is_some_and(|at| is_fresh(at, now)),
            "dns_evidence_stale",
        );
        self.block(!domain.has_verified("dkim"), "dkim_dns_unverified");
        let dmarc = self.check_dmarc(domain, now);
        let Some(proof) = proof else {
            self.block(true, "transport_evidence_missing");
            self.block(true, "transport_evidence_configuration_changed");
            return;
        };
        self.block(proof.revoked_at.is_some(), "transport_evidence_revoked");
        self.block(
            proof.config_fingerprint != fingerprint,
            "transport_evidence_configuration_changed",
        );
        let Some(evidence) = attested(proof) else {
            self.block(true, "transport_evidence_missing");
            return;
        };
        self.check_headers(domain, dmarc.as_ref(), &evidence, instance, now);
        self.check_provider_dns(config, domain, kind, &evidence, now);
    }

    fn check_dmarc(&mut self, domain: &Domain, now: DateTime<Utc>) -> Option<Dmarc> {
        let dmarc = serde_json::from_value::<Dmarc>(domain.dmarc_evidence.clone())
            .ok()
            .filter(|dmarc| dmarc.status == "verified" && dmarc.policy.is_some());
        let Some(dmarc) = dmarc else {
            self.block(true, "dmarc_unverified");
            return None;
        };
        self.block(!is_fresh(dmarc.checked_at, now), "dmarc_evidence_stale");
        let expected = if dmarc.inherited {
            organization(&domain.name)
        } else {
            Some(normal(&domain.name))
        };
        self.block(
            Some(normal(&dmarc.record_domain)) != expected,
            "dmarc_evidence_mismatch",
        );
        Some(dmarc)
    }

    fn check_headers(
        &mut self,
        domain: &Domain,
        dmarc: Option<&Dmarc>,
        evidence: &Evidence,
        instance: &str,
        now: DateTime<Utc>,
    ) {
        self.block(
            evidence.transport_instance != instance,
            "transport_evidence_mismatch",
        );
        self.block(
            !is_fresh(evidence.checked_at, now),
            "transport_evidence_stale",
        );
        self.block(
            normal(&evidence.header_from_domain) != normal(&domain.name),
            "sender_evidence_mismatch",
        );
        self.block(!evidence.dkim_pass, "dkim_not_passing");
        self.block(!evidence.spf_pass, "spf_not_passing");
        self.block(!evidence.dmarc_pass, "dmarc_not_passing");
        let Some(dmarc) = dmarc else {
            return;
        };
        let covers = |passed: bool, authenticated: &str, mode: Option<Alignment>| {
            let mode = mode.unwrap_or(Alignment::Relaxed);
            passed && aligned(&domain.name, authenticated, mode)
        };
        let dkim = covers(evidence.dkim_pass, &evidence.dkim_domain, dmarc.adkim);
        let spf = covers(evidence.spf_pass, &evidence.mail_from_domain, dmarc.aspf);
        self.block(!dkim && !spf, "dmarc_unaligned");
        self.dkim_aligned = Some(dkim);
        self.spf_aligned = Some(spf);
    }

    fn check_provider_dns(
        &mut self,
        config: &Config,
        domain: &Domain,
        kind: &str,
        evidence: &Evidence,
        now: DateTime<Utc>,
    ) {
        match kind {
            "postal" => self.check_postal(config, domain, evidence),
            "ses" => self.check_ses(domain, evidence, now),
            "smtp" => {}
            _ => self.block(true, "transport_unsupported"),
        }
    }

    fn check_postal(&mut self, config: &Config, domain: &Domain, evidence: &Evidence) {
        let name = normal(&domain.name);
        let setting = |names: &[&str], default: &str| {
            names
                .iter()
                .find_map(|name| config.env.get(*name).filter(|value| !value.is_empty()))
                .map_or_else(|| default.to_owned(), |value| normal(value))
        };
        let expected = format!("{}.{name}", setting(&["POSTAL_RETURN_PATH_PREFIX"], "psrp"));
        let target = setting(
            &["POSTAL_RETURN_PATH", "POSTAL_HOSTNAME"],
            "postal.localhost",
        );
        let text = |record: &Value, field: &str| normal(record[field].as_str().unwrap_or_default());
        self.block(
            !domain.has_record(|record| record["purpose"] == "spf" && text(record, "name") == name),
            "postal_spf_unverified",
        );
        self.block(
            normal(&evidence.mail_from_domain) != expected,
            "postal_return_path_mismatch",
        );
        self.block(
            !domain.has_record(|record| {
                record["purpose"] == "return_path"
                    && record["type"] == "CNAME"
                    && text(record, "name") == expected
                    && text(record, "value") == target
            }),
            "postal_return_path_unverified",
        );
    }

    fn check_ses(&mut self, domain: &Domain, evidence: &Evidence, now: DateTime<Utc>) {
        let verified = evidence.ses.as_ref().is_some_and(|ses| {
            ses.identity_verified
                && ses.status == "SUCCESS"
                && ses.behavior_on_mx_failure == "REJECT_MESSAGE"
                && ses.mail_from_domain == evidence.mail_from_domain
                && is_fresh(ses.checked_at, now)
        });
        self.block(!verified, "ses_mail_from_unverified");
        let parent = format!(".{}", normal(&domain.name));
        self.block(
            !normal(&evidence.mail_from_domain).ends_with(&parent),
            "ses_mail_from_mismatch",
        );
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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const POSTAL: (&str, &str) = ("postal-route-v1", "fingerprint");

    fn config() -> Config {
        let env = [
            ("DATABASE_URL", "postgres://localhost/flare"),
            ("JWT_SECRET", "01234567890123456789012345678901"),
            ("FLARE_STORAGE_DIR", "/tmp/flare"),
            (
                "FLARE_ENCRYPTION_KEY",
                "CQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQk=",
            ),
            ("POSTAL_RETURN_PATH", "rp.postal.example.net"),
        ]
        .map(|(name, value)| (name.to_owned(), value.to_owned()));
        Config::from_map(env.into_iter().collect()).unwrap()
    }

    struct Case {
        domain: Domain,
        proof: Option<Proof>,
        now: DateTime<Utc>,
    }

    impl Case {
        fn new() -> Self {
            let now = Utc::now();
            let checked_at = now - Duration::hours(1);
            Self {
                domain: Domain {
                    name: "example.com".into(),
                    status: "verified".into(),
                    sending: true,
                    enforce_tls: false,
                    checked_at: Some(checked_at),
                    records: json!([
                        {"purpose": "dkim", "status": "verified"},
                        {"purpose": "spf", "name": "example.com", "status": "verified"},
                        {"purpose": "return_path", "type": "CNAME", "name": "psrp.example.com",
                         "value": "rp.postal.example.net", "status": "verified"},
                    ]),
                    dmarc_evidence: json!({"status": "verified", "record_domain": "example.com", "policy": "none",
                        "adkim": "s", "aspf": "s", "checked_at": checked_at, "inherited": false}),
                    dkim_selector: "flare".into(),
                    dkim_public: String::new(),
                    dkim_private_cipher: String::new(),
                    return_path: None,
                },
                proof: Some(Proof {
                    transport_instance: POSTAL.0.into(),
                    config_fingerprint: POSTAL.1.into(),
                    revoked_at: None,
                    evidence: json!({"kind": "received_headers", "provenance": "operator_attested_receiver_headers",
                        "transport_instance": POSTAL.0, "proof_reference": "secure-evidence:receipt-123",
                        "checked_at": checked_at, "header_from_domain": "example.com", "dkim_domain": "example.com",
                        "dkim_pass": true, "mail_from_domain": "psrp.example.com", "spf_pass": true, "dmarc_pass": true}),
                }),
                now,
            }
        }

        fn assess(&self) -> Assessment {
            let mut found = Assessment::default();
            found.check_provider(
                &config(),
                &self.domain,
                "postal",
                POSTAL,
                self.proof.as_ref(),
                self.now,
            );
            found
        }

        fn evidence(&mut self, field: &str, value: impl Into<Value>) {
            self.proof.as_mut().unwrap().evidence[field] = value.into();
        }
    }

    #[test]
    fn exact_dkim_carries_dmarc_when_strict_spf_is_unaligned() {
        let found = Case::new().assess();
        assert_eq!(found.blockers, Vec::<&str>::new());
        assert_eq!(found.dkim_aligned, Some(true));
        assert_eq!(found.spf_aligned, Some(false));
    }

    #[test]
    fn dns_ownership_alone_never_makes_a_transport_ready() {
        let mut case = Case::new();
        case.proof.as_mut().unwrap().evidence = json!({});
        assert_eq!(case.assess().blockers, ["transport_evidence_missing"]);
    }

    #[test]
    fn old_future_revoked_and_moved_evidence_blocks() {
        let mut case = Case::new();
        for at in [
            case.now - Duration::hours(24),
            case.now + Duration::seconds(1),
        ] {
            case.domain.checked_at = Some(at);
            assert!(case.assess().blockers.contains(&"dns_evidence_stale"));
        }
        let mut case = Case::new();
        case.evidence("transport_instance", "another-route");
        case.evidence("checked_at", json!(case.now - Duration::hours(24)));
        case.proof.as_mut().unwrap().revoked_at = Some(case.now);
        case.proof.as_mut().unwrap().config_fingerprint = "changed".into();
        case.domain.dmarc_evidence["status"] = "missing".into();
        let found = case.assess();
        for blocker in [
            "transport_evidence_revoked",
            "transport_evidence_configuration_changed",
            "transport_evidence_mismatch",
            "transport_evidence_stale",
            "dmarc_unverified",
        ] {
            assert!(found.blockers.contains(&blocker), "{blocker}");
        }
        assert_eq!(found.dkim_aligned, None);
    }

    #[test]
    fn a_transport_that_is_gone_is_never_ready() {
        let case = Case::new();
        let proof = case.proof.clone().unwrap();
        let config = config();
        let sender = Sender::new(case.domain, true, Vec::new());
        let found = sender.assess_unavailable(&config, &proof, case.now);
        assert!(!found.ready);
        assert_eq!(
            found.blockers,
            ["transport_unsupported", "transport_unavailable"]
        );
    }

    #[test]
    fn headers_of_another_sender_or_return_path_block() {
        let mut case = Case::new();
        case.evidence("header_from_domain", "evil.example");
        case.evidence("dkim_domain", "evil.example");
        case.evidence("mail_from_domain", "rp.postal.example.net");
        let blockers = case.assess().blockers;
        for blocker in [
            "sender_evidence_mismatch",
            "dmarc_unaligned",
            "postal_return_path_mismatch",
        ] {
            assert!(blockers.contains(&blocker), "{blocker}");
        }
    }
}
