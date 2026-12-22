use crate::{app::App, counters::JOB_RUNS};
use futures::{FutureExt, future::BoxFuture};
use std::{collections::HashMap, panic::AssertUnwindSafe, sync::Arc, time::Duration};
use tokio::{sync::Notify, task::JoinSet};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

type Run = dyn Fn(App, CancellationToken) -> BoxFuture<'static, anyhow::Result<u64>> + Send + Sync;

#[derive(Clone)]
pub struct Job {
    pub name: &'static str,
    every: Duration,
    wake: Option<Arc<Notify>>,
    run: Arc<Run>,
}

impl Job {
    pub fn new<F, Fut>(name: &'static str, every: Duration, run: F) -> Self
    where
        F: Fn(App) -> Fut + Send + Sync + 'static,
        Fut: Future<Output = anyhow::Result<u64>> + Send + 'static,
    {
        Self::until_stopped(name, every, move |app, _| run(app))
    }

    pub fn until_stopped<F, Fut>(name: &'static str, every: Duration, run: F) -> Self
    where
        F: Fn(App, CancellationToken) -> Fut + Send + Sync + 'static,
        Fut: Future<Output = anyhow::Result<u64>> + Send + 'static,
    {
        Self {
            name,
            every,
            wake: None,
            run: Arc::new(move |app, stop| run(app, stop).boxed()),
        }
    }

    pub fn woken_by(mut self, wake: Arc<Notify>) -> Self {
        self.wake = Some(wake);
        self
    }

    pub async fn run_once(&self, app: &App) -> anyhow::Result<u64> {
        self.start(app, CancellationToken::new()).await
    }

    async fn start(&self, app: &App, stop: CancellationToken) -> anyhow::Result<u64> {
        let result = AssertUnwindSafe((self.run)(app.clone(), stop))
            .catch_unwind()
            .await
            .unwrap_or_else(|_| Err(anyhow::anyhow!("job panicked")));
        let outcome = if result.is_ok() {
            "completed"
        } else {
            "failed"
        };
        JOB_RUNS.add(self.name, outcome);
        result
    }

    async fn pause(&self, length: Duration) {
        match &self.wake {
            Some(wake) => {
                let _ = tokio::time::timeout(length, wake.notified()).await;
            }
            None => tokio::time::sleep(length).await,
        }
    }

    async fn repeat(self, app: App, stop: CancellationToken) {
        while !stop.is_cancelled() {
            let pause = match self.start(&app, stop.clone()).await {
                Ok(0) => self.every,
                Ok(_) => continue,
                Err(error) => {
                    tracing::error!(job = self.name, error = %format!("{error:#}"), "job failed");
                    self.every.max(Duration::from_secs(1))
                }
            };
            tokio::select! {
                () = stop.cancelled() => break,
                () = self.pause(pause) => {}
            }
        }
    }
}

pub async fn run(app: App, jobs: Vec<Job>, stop: CancellationToken) {
    let mut running = JoinSet::new();
    for job in jobs {
        running.spawn(job.repeat(app.clone(), stop.clone()));
    }
    while running.join_next().await.is_some() {}
}

#[derive(Clone, Copy, Debug)]
pub struct Limits {
    pub total: usize,
    pub per_org: usize,
    pub poll: Duration,
}

impl Limits {
    fn full(&self, running: impl Iterator<Item = Uuid>) -> Vec<Uuid> {
        let mut counts = HashMap::new();
        for org_id in running {
            *counts.entry(org_id).or_insert(0) += 1;
        }
        counts
            .into_iter()
            .filter(|(_, count)| *count >= self.per_org)
            .map(|(org_id, _)| org_id)
            .collect()
    }
}

pub async fn work<C, Find, Found, Act, Acting>(
    app: App,
    stop: CancellationToken,
    limits: Limits,
    ready: Arc<Notify>,
    claim: Find,
    act: Act,
) -> anyhow::Result<u64>
where
    Find: Fn(App, Vec<Uuid>) -> Found,
    Found: Future<Output = sqlx::Result<Option<(Uuid, C)>>>,
    Act: Fn(App, C) -> Acting,
    Acting: Future<Output = anyhow::Result<()>> + Send + 'static,
{
    let mut tasks = JoinSet::new();
    let mut running = HashMap::new();
    let mut started = 0;
    loop {
        let woken = ready.notified();
        let claimed = if running.len() < limits.total && !stop.is_cancelled() {
            claim(app.clone(), limits.full(running.values().copied())).await
        } else {
            Ok(None)
        };
        match claimed {
            Ok(Some((org_id, claim))) => {
                let task = tasks.spawn(act(app.clone(), claim));
                running.insert(task.id(), org_id);
                started += 1;
                continue;
            }
            Ok(None) if running.is_empty() => return Ok(started),
            Ok(None) => {}
            Err(error) if running.is_empty() => return Err(error.into()),
            Err(error) => tracing::error!(error = %error, "could not claim work"),
        }
        tokio::select! {
            Some(ended) = tasks.join_next_with_id() => {
                let id = match ended {
                    Ok((id, Ok(()))) => id,
                    Ok((id, Err(error))) => {
                        tracing::error!(error = %format!("{error:#}"), "claimed work stopped");
                        id
                    }
                    Err(error) => {
                        tracing::error!(error = %error, "claimed work stopped");
                        error.id()
                    }
                };
                running.remove(&id);
            }
            () = woken => {}
            () = tokio::time::sleep(limits.poll) => {}
        }
    }
}
