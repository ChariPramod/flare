use crate::{message::header_size, resolver::Answers};
use flare_core::dns::Dns;
use flare_mail::address::domain_of;
use mail_auth::{
    AuthenticatedMessage, DkimOutput, DkimResult, DmarcOutput, DmarcResult, MessageAuthenticator,
    Parameters, SpfOutput, SpfResult,
    dmarc::{Policy, verify::DmarcParameters},
    hickory_resolver::config::{ResolverConfig, ResolverOpts},
    spf::verify::SpfParameters,
};
use serde::{Deserialize, Serialize};
use std::{net::IpAddr, time::Duration};
use tokio::time::Instant;

const MAX_ROUNDS: usize = 16;
const MAX_SIGNATURES: usize = 10;
const TIME_LIMIT: Duration = Duration::from_secs(5);
const LOOKUP_LIMIT: Duration = Duration::from_secs(2);
const SIGNATURE_HEADERS: [&[u8]; 3] = [
    b"dkim-signature",
    b"dkim2-signature",
    b"arc-message-signature",
];

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Verdict {
    Pass,
    Fail,
    Gray,
    ProcessingFailed,
    Unknown,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SpamVerdict {
    Clean,
    Suspicious,
    Spam,
    Unknown,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct Authentication {
    pub spf: Verdict,
    pub dkim: Verdict,
    pub dmarc: Verdict,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct Spam {
    pub verdict: SpamVerdict,
    pub reasons: Vec<String>,
}

#[derive(Clone, Debug)]
pub struct Checked {
    pub authentication: Authentication,
    pub spam: Spam,
}

pub struct Origin<'a> {
    pub ip: Option<IpAddr>,
    pub helo: &'a str,
    pub mail_from: &'a str,
    pub host: &'a str,
}

impl Checked {
    pub fn unknown() -> Self {
        Self::same(Verdict::Unknown)
    }

    fn same(verdict: Verdict) -> Self {
        Self {
            authentication: Authentication {
                spf: verdict,
                dkim: verdict,
                dmarc: verdict,
            },
            spam: Spam {
                verdict: SpamVerdict::Unknown,
                reasons: Vec::new(),
            },
        }
    }
}

fn signatures(raw: &[u8]) -> usize {
    raw[..header_size(raw)]
        .split(|byte| *byte == b'\n')
        .filter(|line| {
            SIGNATURE_HEADERS.iter().any(|name| {
                line.get(..name.len())
                    .is_some_and(|start| start.eq_ignore_ascii_case(name))
            })
        })
        .count()
}

pub async fn check(dns: &dyn Dns, raw: &[u8], origin: &Origin<'_>) -> anyhow::Result<Checked> {
    if signatures(raw) > MAX_SIGNATURES {
        let mut checked = Checked::same(Verdict::ProcessingFailed);
        checked.spam.verdict = SpamVerdict::Suspicious;
        checked.spam.reasons = vec!["too_many_signatures".to_owned()];
        return Ok(checked);
    }
    let config = ResolverConfig::from_parts(None, Vec::new(), Vec::new());
    let authenticator = MessageAuthenticator::new(config, ResolverOpts::default())?;
    let Some(message) = AuthenticatedMessage::parse(raw) else {
        return Ok(Checked::unknown());
    };
    let answers = Answers::default();
    let deadline = Instant::now() + TIME_LIMIT;
    for _ in 0..MAX_ROUNDS {
        let checked = evaluate(&authenticator, &answers, &message, origin).await;
        let until = deadline.min(Instant::now() + LOOKUP_LIMIT);
        if !answers.fetch(dns, until).await {
            return Ok(checked);
        }
    }
    Ok(Checked::same(Verdict::ProcessingFailed))
}

async fn evaluate(
    authenticator: &MessageAuthenticator,
    answers: &Answers,
    message: &AuthenticatedMessage<'_>,
    origin: &Origin<'_>,
) -> Checked {
    let dkim = authenticator
        .verify_dkim(Parameters::new(message).with_cache(answers))
        .await;
    let spf = match origin.ip {
        Some(ip) => {
            let params = if origin.mail_from.is_empty() {
                SpfParameters::helo(ip, origin.helo, origin.host)
            } else {
                SpfParameters::mail_from(ip, origin.helo, origin.host, origin.mail_from)
            };
            Some(
                authenticator
                    .verify_spf(Parameters::new(params).with_cache(answers))
                    .await,
            )
        }
        None => None,
    };
    let unchecked = SpfOutput::new(String::new());
    let envelope_domain = match origin.mail_from {
        "" => origin.helo,
        address => domain_of(address),
    };
    let params = DmarcParameters::new(
        message,
        &dkim,
        envelope_domain,
        spf.as_ref().unwrap_or(&unchecked),
    );
    let dmarc = authenticator
        .verify_dmarc(Parameters::new(params).with_cache(answers))
        .await;
    let authentication = Authentication {
        spf: spf
            .as_ref()
            .map_or(Verdict::Unknown, |output| spf_verdict(output.result())),
        dkim: dkim_verdict(&dkim),
        dmarc: dmarc_verdict(&dmarc),
    };
    Checked {
        spam: judge(
            authentication,
            matches!(dmarc.result(), DmarcResult::Fail(_)),
        ),
        authentication,
    }
}

fn spf_verdict(result: SpfResult) -> Verdict {
    match result {
        SpfResult::Pass => Verdict::Pass,
        SpfResult::Fail => Verdict::Fail,
        SpfResult::SoftFail | SpfResult::Neutral | SpfResult::None => Verdict::Gray,
        SpfResult::TempError | SpfResult::PermError => Verdict::ProcessingFailed,
    }
}

fn dkim_verdict(outputs: &[DkimOutput<'_>]) -> Verdict {
    let any =
        |wanted: fn(&DkimResult) -> bool| outputs.iter().any(|output| wanted(output.result()));
    if outputs.is_empty() {
        Verdict::Gray
    } else if any(|result| matches!(result, DkimResult::Pass)) {
        Verdict::Pass
    } else if any(|result| matches!(result, DkimResult::TempError(_))) {
        Verdict::ProcessingFailed
    } else {
        Verdict::Fail
    }
}

fn dmarc_verdict(output: &DmarcOutput) -> Verdict {
    match output.result() {
        DmarcResult::Pass => Verdict::Pass,
        DmarcResult::TempError(_) => Verdict::ProcessingFailed,
        DmarcResult::None => Verdict::Gray,
        DmarcResult::Fail(_) | DmarcResult::PermError(_) => match output.policy() {
            Policy::Quarantine | Policy::Reject => Verdict::Fail,
            Policy::None | Policy::Unspecified => Verdict::Gray,
        },
    }
}

fn judge(authentication: Authentication, dmarc_failed: bool) -> Spam {
    let Authentication { spf, dkim, dmarc } = authentication;
    let (verdict, reason) = if dmarc == Verdict::Fail {
        (SpamVerdict::Spam, Some("dmarc_failed"))
    } else if dmarc == Verdict::Pass {
        (SpamVerdict::Clean, None)
    } else if dmarc_failed {
        (SpamVerdict::Suspicious, Some("dmarc_failed"))
    } else if spf == Verdict::Fail && dkim != Verdict::Pass {
        (SpamVerdict::Suspicious, Some("spf_failed"))
    } else if spf == Verdict::Pass || dkim == Verdict::Pass {
        (SpamVerdict::Clean, None)
    } else {
        (SpamVerdict::Suspicious, Some("unauthenticated"))
    };
    Spam {
        verdict,
        reasons: reason.into_iter().map(str::to_owned).collect(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use flare_core::{
        dns::{FakeDns, Mx},
        testing::dkim_pair,
    };
    use flare_mail::dkim::{SigningKey, sign};
    use tokio::time::sleep;

    const RAW: &[u8] =
        b"From: Ada <ada@news.example.org>\r\nTo: support@example.com\r\nSubject: Hi\r\nDate: Mon, 4 May 2026 10:00:00 +0000\r\nMessage-ID: <1@example.org>\r\n\r\nHello\r\n";

    fn origin(ip: &str) -> Origin<'static> {
        Origin {
            ip: ip.parse().ok(),
            helo: "mx.example.org",
            mail_from: "bounce@example.org",
            host: "mx.flare.test",
        }
    }

    fn dns(policy: &str) -> FakeDns {
        let dns = FakeDns::default();
        dns.set_txt(
            "example.org",
            &["v=spf1 include:_spf.example.net -all", "unrelated=1"],
        );
        dns.set_txt("_spf.example.net", &["v=spf1 a:out.example.net mx ~all"]);
        dns.set_ips("out.example.net", &["192.0.2.7".parse().unwrap()]);
        dns.set_mx("_spf.example.net", &[(10, "mail.example.net")]);
        dns.set_ips("mail.example.net", &["2001:db8::7".parse().unwrap()]);
        dns.set_txt("_dmarc.example.org", &[policy]);
        dns.set_txt(
            "s1._domainkey.example.org",
            &[&format!("v=DKIM1; k=rsa; p={}", dkim_pair().public_key)],
        );
        dns
    }

    async fn verdicts(dns: &FakeDns, raw: &[u8], ip: &str) -> (Authentication, Spam) {
        let checked = check(dns, raw, &origin(ip)).await.unwrap();
        (checked.authentication, checked.spam)
    }

    #[tokio::test]
    async fn verifies_mail_through_the_configured_resolver() {
        let dns = dns("v=DMARC1; p=reject");
        for ip in ["192.0.2.7", "2001:db8::7"] {
            let (authentication, spam) = verdicts(&dns, RAW, ip).await;
            assert_eq!(authentication.spf, Verdict::Pass);
            assert_eq!(authentication.dkim, Verdict::Gray);
            assert_eq!(authentication.dmarc, Verdict::Pass);
            assert_eq!(spam.verdict, SpamVerdict::Clean);
        }
        let signed = sign(
            RAW,
            &SigningKey {
                domain: "example.org",
                selector: "s1",
                private_pem: &dkim_pair().private_pem,
            },
        )
        .unwrap();
        let (authentication, _) = verdicts(&dns, &signed, "198.51.100.1").await;
        assert_eq!(
            (
                authentication.spf,
                authentication.dkim,
                authentication.dmarc
            ),
            (Verdict::Fail, Verdict::Pass, Verdict::Pass)
        );
        let tampered = String::from_utf8(signed)
            .unwrap()
            .replace("Hello", "Pay me");
        let (authentication, spam) = verdicts(&dns, tampered.as_bytes(), "198.51.100.1").await;
        assert_eq!(authentication.dkim, Verdict::Fail);
        assert_eq!(authentication.dmarc, Verdict::Fail);
        assert_eq!(spam.verdict, SpamVerdict::Spam);
        assert_eq!(spam.reasons, ["dmarc_failed"]);
    }

    #[tokio::test]
    async fn weak_policies_make_mail_suspicious_not_spam() {
        let (authentication, spam) = verdicts(&dns("v=DMARC1; p=none"), RAW, "198.51.100.1").await;
        assert_eq!(authentication.dmarc, Verdict::Gray);
        assert_eq!(spam.verdict, SpamVerdict::Suspicious);
        let (authentication, spam) = verdicts(&FakeDns::default(), RAW, "198.51.100.1").await;
        assert_eq!(authentication.spf, Verdict::Gray);
        assert_eq!(spam.reasons, ["unauthenticated"]);
    }

    struct Slow {
        dns: FakeDns,
        name: &'static str,
        delay: Duration,
    }

    impl Slow {
        async fn wait(&self, name: &str) {
            if name.trim_end_matches('.').ends_with(self.name) {
                sleep(self.delay).await;
            }
        }
    }

    #[async_trait::async_trait]
    impl Dns for Slow {
        async fn txt(&self, name: &str) -> anyhow::Result<Vec<String>> {
            self.wait(name).await;
            self.dns.txt(name).await
        }

        async fn mx(&self, name: &str) -> anyhow::Result<Vec<Mx>> {
            self.wait(name).await;
            self.dns.mx(name).await
        }

        async fn cname(&self, name: &str) -> anyhow::Result<Option<String>> {
            self.wait(name).await;
            self.dns.cname(name).await
        }

        async fn ips(&self, name: &str) -> anyhow::Result<Vec<IpAddr>> {
            self.wait(name).await;
            self.dns.ips(name).await
        }
    }

    #[tokio::test]
    async fn a_chain_of_slow_lookups_is_cut_short() {
        let dns = FakeDns::default();
        dns.set_txt("example.org", &["v=spf1 include:1.slow.example -all"]);
        for hop in 1..9 {
            let record = format!("v=spf1 include:{}.slow.example -all", hop + 1);
            dns.set_txt(&format!("{hop}.slow.example"), &[&record]);
        }
        dns.set_txt("9.slow.example", &["v=spf1 +all"]);
        let slow = Slow {
            dns,
            name: "slow.example",
            delay: Duration::from_millis(900),
        };
        let started = Instant::now();
        let checked = check(&slow, RAW, &origin("198.51.100.1")).await.unwrap();
        assert!(started.elapsed() < Duration::from_secs(6));
        assert_eq!(checked.authentication.spf, Verdict::ProcessingFailed);
    }

    #[tokio::test]
    async fn a_signature_with_dead_dns_does_not_hide_a_dmarc_failure() {
        let slow = Slow {
            dns: dns("v=DMARC1; p=reject"),
            name: "dead.example",
            delay: Duration::from_secs(3600),
        };
        let signed = sign(
            RAW,
            &SigningKey {
                domain: "dead.example",
                selector: "s1",
                private_pem: &dkim_pair().private_pem,
            },
        )
        .unwrap();
        let checked = check(&slow, &signed, &origin("198.51.100.1"))
            .await
            .unwrap();
        assert_eq!(checked.authentication.dkim, Verdict::ProcessingFailed);
        assert_eq!(checked.spam.verdict, SpamVerdict::Spam);
    }

    #[tokio::test]
    async fn mail_with_too_many_signatures_is_not_verified() {
        for (count, reason) in [(10, "dmarc_failed"), (11, "too_many_signatures")] {
            let signature =
                "DKIM-Signature: v=1; a=rsa-sha256; d=a.example; s=s; h=from; bh=YQ==; b=YQ==\r\n";
            let raw = [signature.repeat(count).as_bytes(), RAW].concat();
            let (_, spam) = verdicts(&dns("v=DMARC1; p=none"), &raw, "198.51.100.1").await;
            assert_eq!(spam.verdict, SpamVerdict::Suspicious);
            assert_eq!(spam.reasons, [reason]);
        }
    }
}
