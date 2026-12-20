mod admission;
mod audience;
mod capture;
mod claim;
mod content;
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
use futures::{FutureExt, StreamExt, stream::iter};
use outcome::Outcome;
use std::{
    collections::HashMap,
    panic::AssertUnwindSafe,
    sync::{Arc, Mutex, PoisonError},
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
const LEFTOVER_WAIT: Duration = Duration::from_secs(1);
const MAX_NEEDS: usize = 6;
const PARALLEL_GROUPS: usize = 10;

type Gate = Arc<tokio::sync::Mutex<()>>;

pub(crate) struct Engine {
    transports: Transports,
    client: Client,
    destinations: Destinations,
    evidence: DnsEvidence,
    paced: Mutex<HashMap<Uuid, Instant>>,
    gates: Mutex<HashMap<Uuid, Gate>>,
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
            gates: Mutex::default(),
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
            let claims = match self.claim(&app, &running.by_organization, free).await {
                Ok(claims) => claims,
                Err(error) if running.tasks.is_empty() => return Err(error),
                Err(error) => {
                    tracing::error!(error = %format!("{error:#}"), "could not claim messages");
                    Vec::new()
                }
            };
            let full = claims.len() == free;
            delivered += claims.len() as u64;
            for claim in claims {
                let org_id = claim.tenant.org_id;
                *running.by_organization.entry(org_id).or_default() += 1;
                let (engine, app, stop) = (self.clone(), app.clone(), stop.clone());
                running.tasks.spawn(async move {
                    let work = AssertUnwindSafe(engine.handle(&app, &claim, &stop));
                    if work.catch_unwind().await.is_err() {
                        tracing::error!(message_id = %claim.id, "delivery panicked");
                    }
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

    async fn handle(&self, app: &App, claim: &Claim, stop: &CancellationToken) {
        let result = tokio::select! {
            result = self.deliver(app, claim, stop) => result,
            () = claim.keep_alive(app) => return,
        };
        if let Err(error) = result {
            tracing::error!(message_id = %claim.id, error = %format!("{error:#}"), "delivery stopped");
        }
        app.events_ready.notify_waiters();
    }

    async fn deliver(&self, app: &App, claim: &Claim, stop: &CancellationToken) -> Result<()> {
        if claim.sandbox {
            return capture::deliver(app, claim).await;
        }
        for _ in 0..MAX_NEEDS {
            if stop.is_cancelled() {
                return claim.postpone(app, Duration::ZERO).await;
            }
            match self.admit(app, claim).await? {
                Decision::Settled => return Ok(()),
                Decision::Paced(wait) => return claim.postpone(app, wait).await,
                Decision::Needs(Need::TlsAnswer(instance)) => {
                    self.client.ask_tls_support(&instance).await;
                }
                Decision::Needs(Need::DnsEvidence(question)) => {
                    self.evidence.look_up(app, *question).await;
                }
                Decision::Needs(Need::Destination(domain)) => {
                    if !self.destinations.wait(&domain, DESTINATION_WAIT).await {
                        break;
                    }
                }
                Decision::Send(plan) => return self.send(app, claim, &plan, stop).await,
            }
        }
        claim.postpone(app, schedule::jittered(10)).await
    }

    async fn admit(&self, app: &App, claim: &Claim) -> Result<Decision> {
        let org_id = claim.tenant.org_id;
        let gate = self.gate(org_id);
        let _turn = gate.lock().await;
        if self.is_paced(org_id) {
            return Ok(Decision::Paced(Duration::ZERO));
        }
        let decision = admission::admit(self, app, claim).await?;
        if let Decision::Paced(wait) = &decision {
            self.pace(org_id, *wait);
            return Ok(Decision::Settled);
        }
        Ok(decision)
    }

    fn gate(&self, org_id: Uuid) -> Gate {
        let mut gates = self.gates.lock().unwrap_or_else(PoisonError::into_inner);
        gates.retain(|_, gate| Arc::strong_count(gate) > 1);
        gates.entry(org_id).or_default().clone()
    }

    async fn send(
        &self,
        app: &App,
        claim: &Claim,
        plan: &Plan,
        stop: &CancellationToken,
    ) -> Result<()> {
        let raw = content::load(app, claim, plan).await;
        let raw = raw.inspect_err(|error| {
            tracing::error!(message_id = %claim.id, error = %format!("{error:#}"), "stored message unavailable");
        });
        let raw = raw.as_deref().ok();
        let alone = plan.groups.len() == 1;
        let deliveries = plan.groups.iter().map(|group| async move {
            let report = group.send(self, app, raw, plan, stop).await;
            let outcome = Outcome::of(claim, plan, group, &report);
            let wait = if plan.leftover {
                LEFTOVER_WAIT
            } else {
                outcome.wait
            };
            let settle = alone.then_some(wait);
            outcome.record(app, claim, group, &report, settle).await?;
            anyhow::Ok(wait)
        });
        let deliveries: Vec<_> = deliveries.collect();
        let waits: Vec<Result<Duration>> = iter(deliveries)
            .buffer_unordered(PARALLEL_GROUPS)
            .collect()
            .await;
        let waits = waits.into_iter().collect::<Result<Vec<_>>>()?;
        if !alone {
            let mut tx = app.tenant(claim.tenant).await?;
            let wait = waits.into_iter().max().unwrap_or_default();
            let settled = claim.settle(&mut tx, wait).await?;
            tx.commit().await?;
            settled.clean_up(app, claim.id).await;
        }
        Ok(())
    }

    fn is_paced(&self, org_id: Uuid) -> bool {
        self.paced_organizations().contains(&org_id)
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
