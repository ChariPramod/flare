use crate::{router, submission::SubmissionHandler};
use anyhow::{Context, Result, ensure};
use axum::serve::ListenerExt;
use flare_core::{App, Job, config::Config, jobs};
use flare_mail::smtp_server::{self, ServerOptions};
use std::{
    net::{IpAddr, Ipv4Addr, SocketAddr},
    path::Path,
    sync::Arc,
    time::Duration,
};
use tokio::{net::TcpListener, task::JoinSet};
use tokio_util::sync::CancellationToken;

const IMPLICIT_TLS_PORTS: [u16; 2] = [465, 2465];
const MAX_RECIPIENTS: usize = 50;
const MAX_SMTP_CONNECTIONS: usize = 500;
const DEFAULT_SHUTDOWN: Duration = Duration::from_secs(30);

#[derive(Clone, Copy)]
pub struct Options {
    pub host: Ipv4Addr,
    pub api: bool,
    pub worker: bool,
}

pub struct Server {
    app: App,
    worker: bool,
    tls: Option<Arc<rustls::ServerConfig>>,
    shutdown: Duration,
    http: Option<TcpListener>,
    submission: Option<TcpListener>,
    inbound: Option<TcpListener>,
}

impl Server {
    pub async fn bind(app: App, options: Options) -> Result<Self> {
        let Options { host, api, worker } = options;
        let config = app.config.clone();
        let http = listen("PORT", host, api.then_some(config.port)).await?;
        let submission_port = config.submission_smtp_port.filter(|_| worker);
        let inbound_port = config.inbound_smtp_port.filter(|_| worker);
        let tls = if submission_port.or(inbound_port).is_some() {
            tls(&config)?
        } else {
            None
        };
        ensure!(
            submission_port.is_none() || tls.is_some() || !config.production,
            "SUBMISSION_SMTP_PORT needs SMTP_TLS_CERT and SMTP_TLS_KEY in production"
        );
        let submission_host = if tls.is_some() {
            host
        } else {
            Ipv4Addr::LOCALHOST
        };
        Ok(Self {
            shutdown: shutdown_timeout(&config)?,
            worker,
            http,
            submission: listen("SUBMISSION_SMTP_PORT", submission_host, submission_port).await?,
            inbound: listen("INBOUND_SMTP_PORT", host, inbound_port).await?,
            tls,
            app,
        })
    }

    pub fn http_address(&self) -> Option<SocketAddr> {
        address(&self.http)
    }

    pub fn submission_address(&self) -> Option<SocketAddr> {
        address(&self.submission)
    }

    pub fn inbound_address(&self) -> Option<SocketAddr> {
        address(&self.inbound)
    }

    pub async fn run(self, stop: CancellationToken) -> Result<()> {
        let Self {
            app,
            worker,
            tls,
            shutdown,
            http,
            submission,
            inbound,
        } = self;
        let mut parts = JoinSet::new();
        if let Some(listener) = http {
            let service = router::router(app.clone(), stop.clone())?
                .into_make_service_with_connect_info::<SocketAddr>();
            let listener = listener.tap_io(|stream| {
                let _ = stream.set_nodelay(true);
            });
            let stopped = stop.clone().cancelled_owned();
            parts.spawn(async move {
                axum::serve(listener, service)
                    .with_graceful_shutdown(stopped)
                    .await
                    .context("the HTTP server failed")
            });
        }
        if let Some(listener) = submission {
            let options = ServerOptions {
                require_auth: true,
                require_tls_for_auth: tls.is_some(),
                ..smtp_options(&app.config, app.config.helo_name.clone(), tls.clone())
            };
            let handler = Arc::new(SubmissionHandler::new(app.clone()));
            let implicit_tls = listener
                .local_addr()
                .is_ok_and(|address| IMPLICIT_TLS_PORTS.contains(&address.port()));
            if implicit_tls {
                parts.spawn(smtp_server::serve_tls(
                    listener,
                    options,
                    handler,
                    stop.clone(),
                ));
            } else {
                parts.spawn(smtp_server::serve(listener, options, handler, stop.clone()));
            }
        }
        if let Some(listener) = inbound {
            let options = ServerOptions {
                max_message_bytes: flare_inbox::receive::max_message_bytes(&app.config),
                ..smtp_options(&app.config, app.config.receiving_host.clone(), tls)
            };
            let handler = Arc::new(flare_inbox::receive::handler(app.clone()));
            parts.spawn(smtp_server::serve(listener, options, handler, stop.clone()));
        }
        if worker {
            let work = jobs::run(app.clone(), background_jobs(&app), stop.clone());
            let stopped = stop.clone().cancelled_owned();
            parts.spawn(async move {
                work.await;
                stopped.await;
                Ok(())
            });
        }
        let failure = tokio::select! {
            () = stop.cancelled() => Ok(()),
            Some(ended) = parts.join_next() => ended.context("a server task stopped").flatten(),
        };
        stop.cancel();
        tracing::info!("shutting down");
        let drained = tokio::time::timeout(shutdown, async {
            while let Some(ended) = parts.join_next().await {
                if let Err(error) = ended.context("a server task stopped").flatten() {
                    tracing::error!(error = %format!("{error:#}"), "shutdown problem");
                }
            }
        })
        .await;
        if drained.is_err() {
            tracing::warn!("some work did not finish before the shutdown timeout");
        }
        failure
    }
}

pub fn background_jobs(app: &App) -> Vec<Job> {
    [
        flare_delivery::jobs(app),
        flare_sending::jobs(app),
        flare_audience::jobs(app),
        flare_observe::jobs(app),
        flare_automation::jobs(app),
        flare_inbox::jobs(app),
    ]
    .concat()
}

fn shutdown_timeout(config: &Config) -> Result<Duration> {
    match config.env.get("SHUTDOWN_TIMEOUT_MS") {
        Some(value) if !value.is_empty() => value
            .parse()
            .map(Duration::from_millis)
            .context("SHUTDOWN_TIMEOUT_MS is invalid"),
        _ => Ok(DEFAULT_SHUTDOWN),
    }
}

async fn listen(name: &str, host: Ipv4Addr, port: Option<u16>) -> Result<Option<TcpListener>> {
    let Some(port) = port else { return Ok(None) };
    let address = SocketAddr::new(IpAddr::V4(host), port);
    TcpListener::bind(address)
        .await
        .with_context(|| format!("could not listen on {address} ({name})"))
        .map(Some)
}

fn address(listener: &Option<TcpListener>) -> Option<SocketAddr> {
    listener.as_ref()?.local_addr().ok()
}

fn smtp_options(
    config: &Config,
    hostname: String,
    tls: Option<Arc<rustls::ServerConfig>>,
) -> ServerOptions {
    ServerOptions {
        hostname,
        tls,
        require_auth: false,
        require_tls_for_auth: true,
        max_message_bytes: config.mime_max_bytes,
        max_recipients: MAX_RECIPIENTS,
        max_connections: MAX_SMTP_CONNECTIONS,
    }
}

fn tls(config: &Config) -> Result<Option<Arc<rustls::ServerConfig>>> {
    let (certificate, key) = match (&config.smtp_tls_cert, &config.smtp_tls_key) {
        (Some(certificate), Some(key)) => (certificate, key),
        (None, None) => return Ok(None),
        _ => anyhow::bail!("set both SMTP_TLS_CERT and SMTP_TLS_KEY"),
    };
    let read = |path: &Path| {
        std::fs::read_to_string(path).with_context(|| format!("could not read {}", path.display()))
    };
    flare_mail::tls::server_config(&read(certificate)?, &read(key)?)
        .context("SMTP_TLS_CERT and SMTP_TLS_KEY are not usable")
        .map(Some)
}
