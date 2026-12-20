mod session;
pub(crate) mod wire;

use crate::tls::public_roots;
use rustls::RootCertStore;
use serde::Serialize;
use session::{Envelope, Outcome, Session};
use std::{
    fmt,
    net::IpAddr,
    sync::Arc,
    time::{Duration, Instant},
};
use tokio_util::sync::CancellationToken;
use wire::encode;
pub use wire::enhanced_code;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TlsPolicy {
    Never,
    Opportunistic,
    Required,
}

#[derive(Clone)]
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

impl fmt::Debug for Target {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Target")
            .field("host", &self.host)
            .field("ips", &self.ips)
            .field("port", &self.port)
            .field("tls", &self.tls)
            .field("authenticated", &self.credentials.is_some())
            .finish_non_exhaustive()
    }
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

pub const STOPPED_CODE: &str = "4.3.2";
pub const STOPPED: &str =
    "Flare stopped before it sent the message. It tries again after the restart.";
const ENVELOPE_STEP: &str = "mail_from";
const MAX_PATH: usize = 320;

impl Exchange {
    pub fn failed_before_envelope(&self) -> bool {
        !self.steps.iter().any(|step| step.name == ENVELOPE_STEP)
    }
}

pub(crate) struct Journal {
    steps: Vec<Step>,
    started: Instant,
    last: Instant,
}

impl Journal {
    fn new() -> Self {
        let now = Instant::now();
        Self {
            steps: Vec::new(),
            started: now,
            last: now,
        }
    }

    fn note(&mut self, name: &str, code: Option<u16>, reply: impl Into<String>) {
        let now = Instant::now();
        self.steps.push(Step {
            name: name.to_owned(),
            code,
            reply: Some(reply.into()),
            ms: millis(now - self.last),
        });
        self.last = now;
    }
}

fn millis(elapsed: Duration) -> u64 {
    u64::try_from(elapsed.as_millis()).unwrap_or(u64::MAX)
}

fn sendable(address: &str) -> bool {
    address.len() <= MAX_PATH
        && address
            .bytes()
            .all(|byte| byte.is_ascii_graphic() && !matches!(byte, b'<' | b'>'))
}

pub async fn deliver(target: &Target, from: &str, to: &[String], raw: &[u8]) -> Exchange {
    deliver_trusting(target, from, to, raw, public_roots()).await
}

pub async fn deliver_trusting(
    target: &Target,
    from: &str,
    to: &[String],
    raw: &[u8],
    roots: Arc<RootCertStore>,
) -> Exchange {
    deliver_until(target, from, to, raw, roots, &CancellationToken::new()).await
}

pub async fn deliver_until(
    target: &Target,
    from: &str,
    to: &[String],
    raw: &[u8],
    roots: Arc<RootCertStore>,
    stop: &CancellationToken,
) -> Exchange {
    let mut journal = Journal::new();
    let mut exchange = Exchange {
        destination: target.host.clone(),
        host: Some(target.host.clone()),
        remote_ip: None,
        tls_version: None,
        tls_cipher: None,
        recipients: Vec::new(),
        steps: Vec::new(),
        duration_ms: 0,
    };
    let mut decided: Vec<Option<Outcome>> =
        to.iter().map(|address| refuse_locally(address)).collect();
    let outcome = if !sendable(from) {
        Outcome::local(
            Verdict::Permanent,
            Some("5.1.7"),
            "The sender address is not valid in SMTP.",
        )
    } else {
        let body = encode(raw);
        let envelope = Envelope {
            from,
            to,
            body: &body,
        };
        let offer = async {
            let mut session =
                connect(target, &roots, &mut exchange, &mut journal, &decided).await?;
            let offered = session.offer(&envelope, &mut decided, &mut journal).await;
            Ok((session, offered))
        };
        match stop.run_until_cancelled(offer).await {
            Some(Ok((mut session, offered))) => {
                let outcome = match offered {
                    Ok(()) => session.finish(&mut journal).await,
                    Err(outcome) => outcome,
                };
                session.quit(&mut journal).await;
                outcome
            }
            Some(Err(outcome)) => outcome,
            None => {
                journal.note("stopped", None, STOPPED);
                Outcome::local(Verdict::Transient, Some(STOPPED_CODE), STOPPED)
            }
        }
    };
    exchange.recipients = to
        .iter()
        .zip(decided)
        .map(|(address, own)| {
            own.unwrap_or_else(|| outcome.clone())
                .for_recipient(address)
        })
        .collect();
    exchange.duration_ms = millis(journal.started.elapsed());
    exchange.steps = journal.steps;
    exchange
}

fn refuse_locally(address: &str) -> Option<Outcome> {
    let valid = sendable(address) && address.contains('@');
    (!valid).then(|| {
        Outcome::local(
            Verdict::Permanent,
            Some("5.1.3"),
            "The recipient address is not valid in SMTP.",
        )
    })
}

async fn connect(
    target: &Target,
    roots: &Arc<RootCertStore>,
    exchange: &mut Exchange,
    journal: &mut Journal,
    decided: &[Option<Outcome>],
) -> Result<Session, Outcome> {
    let mut outcome = Outcome::local(
        Verdict::Transient,
        Some("4.4.3"),
        "The server has no address to connect to.",
    );
    if decided.iter().all(Option::is_some) {
        return Err(outcome);
    }
    let usable = target.ips.iter().filter(|ip| {
        target
            .source_ip
            .is_none_or(|source| source.is_ipv4() == ip.is_ipv4())
    });
    for ip in usable {
        exchange.remote_ip = Some(*ip);
        for encrypt in [true, false] {
            match Session::open(target, *ip, roots, encrypt, journal).await {
                Ok(session) => {
                    if let Some(tls) = &session.tls {
                        exchange.tls_version.clone_from(&tls.version);
                        exchange.tls_cipher.clone_from(&tls.cipher);
                    }
                    return Ok(session);
                }
                Err(refusal) => {
                    outcome = refusal.outcome;
                    if !refusal.retry_in_plaintext {
                        break;
                    }
                }
            }
        }
        if outcome.verdict != Verdict::Transient {
            break;
        }
    }
    Err(outcome)
}
