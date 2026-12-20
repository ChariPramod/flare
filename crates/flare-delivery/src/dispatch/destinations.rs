use crate::transports::Report;
use flare_mail::{
    bounce::{Category, classify},
    smtp::Verdict,
};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::{
    sync::{OwnedSemaphorePermit, Semaphore},
    time::timeout,
};

const CONNECTIONS: usize = 10;
const FIRST_PAUSE: Duration = Duration::from_secs(30);
const LONGEST_PAUSE: Duration = Duration::from_secs(1_800);
const KNOWN_DESTINATIONS: usize = 10_000;

#[derive(Default)]
struct Pause {
    refusals: u32,
    until: Option<Instant>,
    reason: String,
}

struct Destination {
    slots: Arc<Semaphore>,
    pauses: [Pause; 2],
}

impl Default for Destination {
    fn default() -> Self {
        Self {
            slots: Arc::new(Semaphore::new(CONNECTIONS)),
            pauses: Default::default(),
        }
    }
}

impl Destination {
    fn is_idle(&self, now: Instant) -> bool {
        self.slots.available_permits() == CONNECTIONS
            && self
                .pauses
                .iter()
                .all(|pause| pause.until.is_none_or(|until| now > until + LONGEST_PAUSE))
    }
}

#[derive(Default)]
pub struct Destinations(Mutex<HashMap<String, Destination>>);

impl Destinations {
    fn slots(&self, domain: &str) -> Option<Arc<Semaphore>> {
        let mut known = self.0.lock().ok()?;
        if known.len() >= KNOWN_DESTINATIONS {
            let now = Instant::now();
            known.retain(|_, destination| !destination.is_idle(now));
        }
        Some(known.entry(domain.to_owned()).or_default().slots.clone())
    }

    pub fn try_enter(&self, domain: &str) -> Option<OwnedSemaphorePermit> {
        self.slots(domain)?.try_acquire_owned().ok()
    }

    pub async fn wait(&self, domain: &str, patience: Duration) -> bool {
        let Some(slots) = self.slots(domain) else {
            return false;
        };
        matches!(timeout(patience, slots.acquire_owned()).await, Ok(Ok(_)))
    }

    pub fn pause_reason(&self, domain: &str, require_tls: bool) -> Option<String> {
        let known = self.0.lock().ok()?;
        let pause = &known.get(domain)?.pauses[usize::from(require_tls)];
        pause
            .until
            .filter(|until| *until > Instant::now())
            .map(|_| pause.reason.clone())
    }

    pub fn observe(&self, domain: &str, require_tls: bool, report: &Report) {
        let refusal = refusal(report);
        let Ok(mut known) = self.0.lock() else {
            return;
        };
        let Some(destination) = known.get_mut(domain) else {
            return;
        };
        let pause = &mut destination.pauses[usize::from(require_tls)];
        match refusal {
            Some(reason) => {
                let now = Instant::now();
                if pause.until.is_some_and(|until| until > now) {
                    return;
                }
                let length = FIRST_PAUSE * 2_u32.saturating_pow(pause.refusals.min(10));
                pause.refusals += 1;
                pause.until = Some(now + length.min(LONGEST_PAUSE));
                pause.reason = reason;
            }
            None => *pause = Pause::default(),
        }
    }
}

fn refusal(report: &Report) -> Option<String> {
    let first = report.recipients.first()?;
    let deferred = first.verdict == Verdict::Transient;
    let unreachable = report
        .exchanges
        .last()
        .is_some_and(|exchange| exchange.failed_before_envelope());
    let throttled = first.code == Some(421)
        || first.code.is_some_and(|code| {
            let found = classify(Some(code), first.enhanced_code.as_deref(), &first.reply);
            found.category == Category::Block
        });
    (deferred && (unreachable || throttled)).then(|| first.reply.clone())
}

#[cfg(test)]
mod tests {
    use super::*;
    use flare_mail::smtp::RecipientResult;

    fn report(verdict: Verdict, code: u16, reply: &str) -> Report {
        Report {
            recipients: vec![RecipientResult {
                address: "a@example.org".into(),
                verdict,
                code: Some(code),
                enhanced_code: None,
                reply: reply.into(),
            }],
            ..Report::default()
        }
    }

    #[test]
    fn a_throttling_destination_is_paused_until_it_accepts_again() {
        let destinations = Destinations::default();
        let permits: Vec<_> = (0..CONNECTIONS)
            .map(|_| destinations.try_enter("example.org").unwrap())
            .collect();
        assert!(destinations.try_enter("example.org").is_none());
        assert!(destinations.try_enter("example.net").is_some());
        drop(permits);

        let pause_reason = |require_tls| destinations.pause_reason("example.org", require_tls);
        let greylisted = report(Verdict::Transient, 450, "4.2.0 Greylisted");
        destinations.observe("example.org", false, &greylisted);
        assert_eq!(pause_reason(false), None);

        let throttled = report(Verdict::Transient, 421, "4.7.0 Try again later");
        destinations.observe("example.org", false, &throttled);
        let reason = pause_reason(false);
        assert_eq!(reason.as_deref(), Some("4.7.0 Try again later"));
        let accepted = report(Verdict::Accepted, 250, "ok");
        destinations.observe("example.org", false, &accepted);
        assert_eq!(pause_reason(false), None);

        destinations.observe("example.org", true, &throttled);
        assert!(pause_reason(true).is_some());
        assert_eq!(pause_reason(false), None);
        destinations.observe("example.org", false, &accepted);
        assert!(pause_reason(true).is_some());
    }
}
