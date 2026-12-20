use crate::app::App;
use futures::{FutureExt, future::BoxFuture};
use std::{panic::AssertUnwindSafe, sync::Arc, time::Duration};
use tokio::{sync::Notify, task::JoinSet};
use tokio_util::sync::CancellationToken;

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
        match AssertUnwindSafe((self.run)(app.clone(), stop))
            .catch_unwind()
            .await
        {
            Ok(result) => result,
            Err(_) => Err(anyhow::anyhow!("job panicked")),
        }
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
