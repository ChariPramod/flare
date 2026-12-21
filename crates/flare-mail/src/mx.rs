use crate::{
    mta_sts::{self, Mode, Policy, PolicyCache},
    smtp::{
        Exchange, RecipientResult, STOPPED, STOPPED_CODE, Step, Target, TlsPolicy, Verdict,
        deliver_until,
    },
};
use flare_core::{
    dns::Dns,
    http::{SafeHttp, is_public},
};
use rustls::RootCertStore;
use std::{
    net::IpAddr,
    sync::Arc,
    time::{Duration, Instant},
};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

const MAX_HOSTS: usize = 5;

pub struct Direct<'a> {
    pub dns: &'a dyn Dns,
    pub http: &'a SafeHttp,
    pub policies: &'a dyn PolicyCache,
    pub roots: Arc<RootCertStore>,
    pub helo: String,
    pub source_ip: Option<IpAddr>,
    pub tls: TlsPolicy,
    pub timeout: Duration,
    pub port: u16,
    pub allow_private_ips: bool,
}

struct Undeliverable {
    verdict: Verdict,
    enhanced_code: &'static str,
    reply: String,
}

impl Undeliverable {
    fn new(verdict: Verdict, enhanced_code: &'static str, reply: String) -> Self {
        Self {
            verdict,
            enhanced_code,
            reply,
        }
    }

    fn exchange(self, domain: &str, host: Option<&str>, to: &[String]) -> Exchange {
        Exchange {
            destination: domain.to_owned(),
            host: host.map(ToOwned::to_owned),
            remote_ip: None,
            tls_version: None,
            tls_cipher: None,
            recipients: to
                .iter()
                .map(|address| RecipientResult {
                    address: address.clone(),
                    verdict: self.verdict,
                    code: None,
                    enhanced_code: Some(self.enhanced_code.to_owned()),
                    reply: self.reply.clone(),
                })
                .collect(),
            steps: Vec::new(),
            duration_ms: 0,
        }
    }
}

async fn unless_stopped<T>(
    stop: &CancellationToken,
    work: impl Future<Output = T>,
) -> Result<T, Undeliverable> {
    let stopped = || Undeliverable::new(Verdict::Transient, STOPPED_CODE, STOPPED.into());
    stop.run_until_cancelled(work).await.ok_or_else(stopped)
}

impl Direct<'_> {
    pub async fn deliver(
        &self,
        domain: &str,
        from: &str,
        to: &[String],
        raw: &[u8],
    ) -> Vec<Exchange> {
        self.deliver_until(domain, from, to, raw, &CancellationToken::new())
            .await
    }

    pub async fn deliver_until(
        &self,
        domain: &str,
        from: &str,
        to: &[String],
        raw: &[u8],
        stop: &CancellationToken,
    ) -> Vec<Exchange> {
        let started = Instant::now();
        let hosts = unless_stopped(stop, self.hosts(domain)).await.flatten();
        let lookup = Step {
            name: "mx_lookup".into(),
            code: None,
            reply: Some(match &hosts {
                Ok(hosts) => hosts.join(", "),
                Err(problem) => problem.reply.clone(),
            }),
            ms: u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX),
        };
        let mut exchanges = match hosts {
            Ok(hosts) => self.walk(domain, &hosts, from, to, raw, stop).await,
            Err(problem) => vec![problem.exchange(domain, None, to)],
        };
        if let Some(first) = exchanges.first_mut() {
            first.duration_ms += lookup.ms;
            first.steps.insert(0, lookup);
        }
        exchanges
    }

    async fn hosts(&self, domain: &str) -> Result<Vec<String>, Undeliverable> {
        let unavailable = |error: anyhow::Error| {
            tracing::debug!(domain, %error, "mail server lookup failed");
            let text = format!("The DNS lookup for {domain} failed. It will be tried again.");
            Undeliverable::new(Verdict::Transient, "4.4.3", text)
        };
        let mut records = self.dns.mx(domain).await.map_err(unavailable)?;
        if records.is_empty() {
            if self.dns.ips(domain).await.map_err(unavailable)?.is_empty() {
                let text = format!("{domain} has no mail server: it has no MX or address record.");
                return Err(Undeliverable::new(Verdict::Permanent, "5.1.2", text));
            }
            return Ok(vec![domain.to_owned()]);
        }
        records.retain(|record| !record.host.is_empty());
        if records.is_empty() {
            let text = format!("{domain} does not accept email: it publishes a null MX record.");
            return Err(Undeliverable::new(Verdict::Permanent, "5.1.10", text));
        }
        records.sort_by_cached_key(|record| (record.preference, Uuid::new_v4()));
        records.truncate(MAX_HOSTS);
        Ok(records.into_iter().map(|record| record.host).collect())
    }

    async fn walk(
        &self,
        domain: &str,
        hosts: &[String],
        from: &str,
        to: &[String],
        raw: &[u8],
        stop: &CancellationToken,
    ) -> Vec<Exchange> {
        let policy = mta_sts::policy(self.dns, self.http, self.policies, domain);
        let policy = match unless_stopped(stop, policy).await {
            Ok(policy) => policy.filter(|policy| policy.mode == Mode::Enforce),
            Err(problem) => return vec![problem.exchange(domain, None, to)],
        };
        let mut exchanges = Vec::new();
        for host in hosts {
            let target = unless_stopped(stop, self.target(host, policy.as_ref())).await;
            let exchange = match target.flatten() {
                Err(problem) => problem.exchange(domain, Some(host), to),
                Ok(target) => {
                    let roots = self.roots.clone();
                    let mut exchange = deliver_until(&target, from, to, raw, roots, stop).await;
                    domain.clone_into(&mut exchange.destination);
                    exchange
                }
            };
            let try_next = !stop.is_cancelled()
                && exchange.failed_before_envelope()
                && exchange
                    .recipients
                    .iter()
                    .any(|recipient| recipient.verdict == Verdict::Transient);
            exchanges.push(exchange);
            if !try_next {
                break;
            }
        }
        exchanges
    }

    async fn target(&self, host: &str, policy: Option<&Policy>) -> Result<Target, Undeliverable> {
        if policy.is_some_and(|policy| !policy.allows(host)) {
            let text = format!("The domain's MTA-STS policy does not allow {host}.");
            return Err(Undeliverable::new(Verdict::Transient, "4.7.5", text));
        }
        let mut ips = self.dns.ips(host).await.map_err(|_| {
            let text = format!("The DNS lookup for {host} failed.");
            Undeliverable::new(Verdict::Transient, "4.4.3", text)
        })?;
        if ips.is_empty() {
            let text = format!("The mail server {host} has no address.");
            return Err(Undeliverable::new(Verdict::Transient, "4.4.3", text));
        }
        if !self.allow_private_ips {
            ips.retain(|ip| is_public(*ip));
        }
        if ips.is_empty() {
            let text = format!("The mail server {host} has no public address.");
            return Err(Undeliverable::new(Verdict::Transient, "4.4.4", text));
        }
        Ok(Target {
            host: host.to_owned(),
            ips,
            port: self.port,
            implicit_tls: false,
            tls: policy.map_or(self.tls, |_| TlsPolicy::Required),
            credentials: None,
            helo: self.helo.clone(),
            source_ip: self.source_ip,
            timeout: self.timeout,
        })
    }
}
