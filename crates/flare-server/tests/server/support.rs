use flare_core::testing::TestApp;
use flare_sdk::Flare;
use flare_server::{Options, Server, startup};
use std::net::{Ipv4Addr, SocketAddr};
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;

pub struct Running {
    pub test: TestApp,
    pub http: SocketAddr,
    pub submission: Option<SocketAddr>,
    pub inbound: Option<SocketAddr>,
    stop: CancellationToken,
    task: JoinHandle<anyhow::Result<()>>,
}

pub const EVERYTHING: Options = Options {
    host: Ipv4Addr::LOCALHOST,
    api: true,
    worker: true,
};

impl Running {
    pub async fn start(settings: &[(&str, &str)]) -> Self {
        let settings: Vec<_> = settings
            .iter()
            .copied()
            .chain([("PORT", "0"), ("WORKER_PORT", "0")])
            .collect();
        Self::with(TestApp::with_env(&settings).await, EVERYTHING).await
    }

    pub async fn with(test: TestApp, options: Options) -> Self {
        startup::install_crypto();
        let server = Server::bind(test.app.clone(), options).await.unwrap();
        let stop = CancellationToken::new();
        Self {
            http: server.http_address().unwrap(),
            submission: server.submission_address(),
            inbound: server.inbound_address(),
            task: tokio::spawn(server.run(stop.clone())),
            stop,
            test,
        }
    }

    pub fn url(&self, path: &str) -> String {
        format!("http://{}{path}", self.http)
    }

    pub fn flare(&self) -> Flare {
        Flare::builder(&self.test.key)
            .base_url(self.url(""))
            .build()
            .unwrap()
    }

    pub fn begin_stop(&self) {
        self.stop.cancel();
    }

    pub async fn stop(self) -> TestApp {
        self.stop.cancel();
        self.task.await.unwrap().unwrap();
        self.test
    }
}
