pub mod config;
mod direct;
mod http;
mod postal;
mod relay;
mod ses;

pub use config::{Identity, Instance, Settings, Transports};

use anyhow::Context;
use flare_core::App;
use flare_mail::{
    mta_sts::MemoryCache,
    smtp::{Exchange, RecipientResult, STOPPED, STOPPED_CODE, Verdict},
};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashMap},
    sync::Mutex,
    time::{Duration, Instant},
};
use tokio_util::sync::CancellationToken;

const TLS_ANSWER_LIFETIME: Duration = Duration::from_secs(300);
const IDENTITY_TIMEOUT: Duration = Duration::from_secs(5);

pub struct Envelope<'a> {
    pub from: &'a str,
    pub to: &'a [String],
    pub raw: &'a [u8],
    pub require_tls: bool,
    pub stop: &'a CancellationToken,
}

#[derive(Debug, Default)]
pub struct Report {
    pub recipients: Vec<RecipientResult>,
    pub exchanges: Vec<Exchange>,
    pub ids: BTreeMap<String, String>,
    pub diagnostics: Value,
    pub retry_after: Option<u64>,
}

pub fn is_stopped(result: &RecipientResult) -> bool {
    result.code.is_none() && result.enhanced_code.as_deref() == Some(STOPPED_CODE)
}

impl Report {
    fn stopped(to: &[String]) -> Self {
        let mut report = Self::uniform(to, Verdict::Transient, STOPPED);
        for recipient in &mut report.recipients {
            recipient.enhanced_code = Some(STOPPED_CODE.into());
        }
        report
    }

    pub fn uniform(to: &[String], verdict: Verdict, reply: &str) -> Self {
        Self {
            recipients: to
                .iter()
                .map(|address| RecipientResult {
                    address: address.clone(),
                    verdict,
                    code: None,
                    enhanced_code: None,
                    reply: reply.to_owned(),
                })
                .collect(),
            diagnostics: json!({}),
            ..Self::default()
        }
    }

    fn from_exchanges(exchanges: Vec<Exchange>) -> Self {
        let mut recipients = exchanges
            .last()
            .map(|exchange| exchange.recipients.clone())
            .unwrap_or_default();
        let refused_at_the_door = exchanges
            .last()
            .is_some_and(Exchange::failed_before_envelope);
        for recipient in &mut recipients {
            if refused_at_the_door
                && recipient.verdict == Verdict::Permanent
                && recipient.code.is_some()
            {
                recipient.verdict = Verdict::Transient;
            }
        }
        Self {
            recipients,
            exchanges,
            diagnostics: json!({}),
            ..Self::default()
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TlsSupport {
    Always,
    Never,
    Ask,
}

impl Instance {
    pub fn tls_support(&self) -> TlsSupport {
        match &self.settings {
            Settings::Direct(_) => TlsSupport::Always,
            Settings::Smtp(smtp) if smtp.delivery_tls_required => TlsSupport::Always,
            Settings::Ses(_) => TlsSupport::Ask,
            Settings::Smtp(_) | Settings::Postal(_) => TlsSupport::Never,
        }
    }

    pub fn sends_per_domain(&self) -> bool {
        matches!(self.settings, Settings::Direct(_))
    }

    pub fn receives_bounces(&self) -> bool {
        matches!(self.settings, Settings::Direct(_) | Settings::Smtp(_))
    }
}

pub struct Client {
    http: reqwest::Client,
    policies: MemoryCache,
    tls_answers: Mutex<HashMap<String, (bool, Instant)>>,
}

impl Client {
    pub fn new() -> anyhow::Result<Self> {
        Ok(Self {
            http: reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .no_proxy()
                .connect_timeout(Duration::from_secs(10))
                .timeout(Duration::from_secs(30))
                .build()
                .context("could not build the provider HTTP client")?,
            policies: MemoryCache::default(),
            tls_answers: Mutex::default(),
        })
    }

    pub fn known_tls_support(&self, instance: &Instance) -> Option<bool> {
        match instance.tls_support() {
            TlsSupport::Always => Some(true),
            TlsSupport::Never => Some(false),
            TlsSupport::Ask => self
                .tls_answers
                .lock()
                .ok()?
                .get(&instance.identity.config_fingerprint)
                .filter(|(_, asked)| asked.elapsed() < TLS_ANSWER_LIFETIME)
                .map(|(answer, _)| *answer),
        }
    }

    pub async fn ask_tls_support(&self, instance: &Instance) {
        let Settings::Ses(ses) = &instance.settings else {
            return;
        };
        let endpoint = ses::endpoint(&ses.region);
        let answer = ses::requires_tls(&self.http, &endpoint, instance, ses)
            .await
            .unwrap_or_else(|error| {
                tracing::warn!(instance = instance.identity.id, error = %format!("{error:#}"), "TLS policy lookup failed");
                false
            });
        if let Ok(mut answers) = self.tls_answers.lock() {
            let key = instance.identity.config_fingerprint.clone();
            answers.insert(key, (answer, Instant::now()));
        }
    }

    pub async fn ses_identity(
        &self,
        instance: &Instance,
        name: &str,
    ) -> anyhow::Result<Option<Value>> {
        let Settings::Ses(ses) = &instance.settings else {
            return Ok(None);
        };
        let endpoint = ses::endpoint(&ses.region);
        let lookup = ses::identity(&self.http, &endpoint, instance, ses, name);
        tokio::time::timeout(IDENTITY_TIMEOUT, lookup)
            .await
            .context("SES did not answer in time")?
    }

    pub async fn send(&self, app: &App, instance: &Instance, envelope: &Envelope<'_>) -> Report {
        if envelope.stop.is_cancelled() {
            return Report::stopped(envelope.to);
        }
        match &instance.settings {
            Settings::Direct(direct) => direct::send(app, direct, &self.policies, envelope).await,
            Settings::Smtp(smtp) => relay::send(app, instance, smtp, envelope).await,
            Settings::Postal(postal) => {
                let key = instance.secret(&postal.api_key_env);
                postal::send(&self.http, &postal.url, key, envelope).await
            }
            Settings::Ses(ses) => {
                let endpoint = ses::endpoint(&ses.region);
                ses::send(&self.http, &endpoint, instance, ses, envelope).await
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use flare_mail::smtp::Step;

    fn refusal(code: u16, steps: &[&str]) -> Verdict {
        let exchange = Exchange {
            destination: "relay.example.test".into(),
            host: None,
            remote_ip: None,
            tls_version: None,
            tls_cipher: None,
            recipients: vec![RecipientResult {
                address: "a@example.org".into(),
                verdict: Verdict::Permanent,
                code: Some(code),
                enhanced_code: None,
                reply: "refused".into(),
            }],
            steps: steps
                .iter()
                .map(|name| Step {
                    name: (*name).to_owned(),
                    code: None,
                    reply: None,
                    ms: 0,
                })
                .collect(),
            duration_ms: 0,
        };
        Report::from_exchanges(vec![exchange]).recipients[0].verdict
    }

    #[test]
    fn a_rejected_login_does_not_fail_the_email() {
        let login = ["connect", "ehlo", "starttls", "auth"];
        assert_eq!(refusal(535, &login), Verdict::Transient);
        let transaction = ["connect", "ehlo", "mail_from", "rcpt_to"];
        assert_eq!(refusal(550, &transaction), Verdict::Permanent);
    }
}
