mod admission;
mod capture;
mod claim;
mod destinations;
mod evidence;
mod outcome;
mod recovery;
mod schedule;

pub(crate) use recovery::recover;

use crate::transports::{Client, Transports};
use admission::{Decision, Need, Plan};
use anyhow::{Context, Result, ensure};
use claim::Claim;
use destinations::Destinations;
use evidence::DnsEvidence;
use flare_core::{App, config::Config};
use futures::{StreamExt, stream::FuturesUnordered};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::{
    task::JoinSet,
    time::{sleep, timeout},
};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

const DEFAULT_CONCURRENCY: usize = 50;
const MAX_CONCURRENCY: usize = 1_000;
const POLL: Duration = Duration::from_secs(1);
const REFILL_WAIT: Duration = Duration::from_millis(50);
const DESTINATION_WAIT: Duration = Duration::from_secs(5);
const MAX_NEEDS: usize = 6;

pub(crate) struct Engine {
    transports: Transports,
    client: Client,
    destinations: Destinations,
    evidence: DnsEvidence,
    paced: Mutex<HashMap<Uuid, Instant>>,
    concurrency: usize,
}

fn concurrency(config: &Config) -> Result<usize> {
    let Some(value) = config.env.get("MAIL_DISPATCH_CONCURRENCY") else {
        return Ok(DEFAULT_CONCURRENCY);
    };
    let value: usize = value
        .parse()
        .context("MAIL_DISPATCH_CONCURRENCY must be a number")?;
    ensure!(
        (1..=MAX_CONCURRENCY).contains(&value),
        "MAIL_DISPATCH_CONCURRENCY must be between 1 and {MAX_CONCURRENCY}"
    );
    Ok(value)
}

struct Running {
    tasks: JoinSet<Uuid>,
    by_organization: HashMap<Uuid, usize>,
}

impl Running {
    async fn finish_one(&mut self) {
        if let Some(Ok(org_id)) = self.tasks.join_next().await
            && let Some(count) = self.by_organization.get_mut(&org_id)
        {
            *count -= 1;
        }
    }
}

impl Engine {
    pub fn new(config: &Config) -> Result<Self> {
        Ok(Self {
            transports: Transports::from_config(config)?,
            client: Client::new()?,
            destinations: Destinations::default(),
            evidence: DnsEvidence::default(),
            paced: Mutex::default(),
            concurrency: concurrency(config)?,
        })
    }

    pub async fn run(self: Arc<Self>, app: App, stop: CancellationToken) -> Result<u64> {
        let mut running = Running {
            tasks: JoinSet::new(),
            by_organization: HashMap::new(),
        };
        let mut delivered = 0;
        while !stop.is_cancelled() {
            let ready = app.mail_ready.notified();
            tokio::pin!(ready);
            ready.as_mut().enable();
            let free = self.concurrency - running.tasks.len();
            let claims = self.claim(&app, &running.by_organization, free).await?;
            let full = claims.len() == free;
            delivered += claims.len() as u64;
            for claim in claims {
                let org_id = claim.tenant.org_id;
                *running.by_organization.entry(org_id).or_default() += 1;
                let (engine, app) = (self.clone(), app.clone());
                running.tasks.spawn(async move {
                    engine.handle(&app, &claim).await;
                    org_id
                });
            }
            if running.tasks.is_empty() {
                return Ok(delivered);
            }
            tokio::select! {
                () = running.finish_one() => {}
                () = &mut ready, if !full => {}
                () = sleep(POLL), if !full => {}
                () = stop.cancelled() => {}
            }
            let refill = self.concurrency.div_ceil(4);
            let _ = timeout(REFILL_WAIT, async {
                while self.concurrency - running.tasks.len() < refill {
                    running.finish_one().await;
                }
            })
            .await;
        }
        while !running.tasks.is_empty() {
            running.finish_one().await;
        }
        Ok(delivered)
    }

    async fn handle(&self, app: &App, claim: &Claim) {
        let result = tokio::select! {
            result = self.deliver(app, claim) => result,
            () = claim.keep_alive(app) => return,
        };
        if let Err(error) = result {
            tracing::error!(message_id = %claim.id, error = %format!("{error:#}"), "delivery stopped");
        }
        app.events_ready.notify_waiters();
    }

    async fn deliver(&self, app: &App, claim: &Claim) -> Result<()> {
        if claim.sandbox {
            return capture::deliver(app, claim).await;
        }
        for _ in 0..MAX_NEEDS {
            if self.pause_left(claim.tenant.org_id).is_some() {
                return claim.postpone(app, Duration::ZERO).await;
            }
            match admission::admit(self, app, claim).await? {
                Decision::Settled => return Ok(()),
                Decision::Paced(wait) => {
                    self.pace(claim.tenant.org_id, wait);
                    return Ok(());
                }
                Decision::Needs(Need::TlsAnswer(instance)) => {
                    self.client.ask_tls_support(&instance).await;
                }
                Decision::Needs(Need::DnsEvidence(question)) => {
                    self.evidence.look_up(app, question).await;
                }
                Decision::Needs(Need::Destination(domain)) => {
                    if !self.destinations.wait(&domain, DESTINATION_WAIT).await {
                        break;
                    }
                }
                Decision::Send(plan) => return self.send(app, claim, plan).await,
            }
        }
        claim.postpone(app, schedule::jittered(10)).await
    }

    async fn send(&self, app: &App, claim: &Claim, plan: Plan) -> Result<()> {
        let raw = match &plan.mime_key {
            Some(key) => app.store.get(key, app.config.mime_max_bytes).await,
            None => Err(anyhow::anyhow!("the message content is gone")),
        };
        let raw = raw.inspect_err(|error| {
            tracing::error!(message_id = %claim.id, error = %format!("{error:#}"), "stored message unavailable");
        });
        let raw = raw.as_deref().ok();
        let mut sending: FuturesUnordered<_> = plan
            .groups
            .iter()
            .map(|group| async move { (group, group.send(self, app, raw, &plan).await) })
            .collect();
        let mut wait = plan.leftover.then_some(Duration::from_secs(1));
        while let Some((group, report)) = sending.next().await {
            let last = sending.is_empty();
            wait = outcome::finish(app, claim, &plan, group, &report, wait, last).await?;
        }
        Ok(())
    }

    fn pause_left(&self, org_id: Uuid) -> Option<Duration> {
        let paced = self.paced.lock().ok()?;
        paced
            .get(&org_id)?
            .checked_duration_since(Instant::now())
            .filter(|left| !left.is_zero())
    }

    fn pace(&self, org_id: Uuid, wait: Duration) {
        if let Ok(mut paced) = self.paced.lock() {
            let now = Instant::now();
            paced.retain(|_, until| *until > now);
            paced.insert(org_id, now + wait);
        }
    }

    fn paced_organizations(&self) -> Vec<Uuid> {
        let now = Instant::now();
        self.paced.lock().map_or_else(
            |_| Vec::new(),
            |paced| {
                paced
                    .iter()
                    .filter(|(_, until)| **until > now)
                    .map(|(org_id, _)| *org_id)
                    .collect()
            },
        )
    }
}
