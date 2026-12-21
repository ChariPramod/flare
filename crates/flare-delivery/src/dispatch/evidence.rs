use crate::readiness::{Domain, dns_blocker};
use flare_core::App;
use std::{
    collections::HashMap,
    net::IpAddr,
    sync::Mutex,
    time::{Duration, Instant},
};

const VALID_FOR: Duration = Duration::from_secs(600);
const RETRY_AFTER: Duration = Duration::from_secs(60);

pub struct Question {
    pub domain: Domain,
    pub mail_from: String,
    pub sources: Vec<IpAddr>,
}

impl Question {
    fn key(&self) -> String {
        format!(
            "{}/{}/{}/{}/{:?}",
            self.domain.name,
            self.domain.dkim_selector,
            self.domain.dkim_public,
            self.mail_from,
            self.sources
        )
    }
}

struct Answer {
    blocker: Option<&'static str>,
    expires: Instant,
}

#[derive(Default)]
pub struct DnsEvidence(Mutex<HashMap<String, Answer>>);

impl DnsEvidence {
    pub fn known(&self, question: &Question) -> Option<Option<&'static str>> {
        let answers = self.0.lock().ok()?;
        answers
            .get(&question.key())
            .filter(|answer| answer.expires > Instant::now())
            .map(|answer| answer.blocker)
    }

    pub async fn look_up(&self, app: &App, question: Question) {
        let Question {
            domain,
            mail_from,
            sources,
        } = &question;
        let blocker = dns_blocker(app.dns.as_ref(), domain, mail_from, sources)
            .await
            .unwrap_or_else(|error| {
                tracing::warn!(domain = domain.name, error = %format!("{error:#}"), "DNS evidence lookup failed");
                Some("dns_evidence_unavailable")
            });
        let now = Instant::now();
        let lifetime = if blocker.is_none() {
            VALID_FOR
        } else {
            RETRY_AFTER
        };
        if let Ok(mut answers) = self.0.lock() {
            answers.retain(|_, answer| answer.expires > now);
            let expires = now + lifetime;
            answers.insert(question.key(), Answer { blocker, expires });
        }
    }
}
