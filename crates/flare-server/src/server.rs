use crate::{router, submission::SubmissionHandler};
use anyhow::{Context, Result, ensure};
use axum::serve::ListenerExt;
use flare_core::{App, Job, config::Config, jobs};
use flare_mail::smtp_server::{self, ServerOptions};
use std::{
    net::{Ipv4Addr, SocketAddr},
    path::Path,
    str::FromStr,
    sync::Arc,
    time::Duration,
};
use tokio::{net::TcpListener, task::JoinSet};
use tokio_util::sync::CancellationToken;

const IMPLICIT_TLS_PORTS: [u16; 2] = [465, 2465];
const MAX_RECIPIENTS: usize = 50;
const MAX_INBOUND_RECIPIENTS: usize = 100;
const MAX_SMTP_CONNECTIONS: usize = 500;
const MAX_SMTP_CONNECTIONS_PER_IP: usize = 50;
const DEFAULT_WORKER_PORT: u16 = 4001;
const DEFAULT_SHUTDOWN: Duration = Duration::from_secs(330);
const LOG_FLUSH: Duration = Duration::from_secs(5);
const MAIL_ENGINE: &str = "rust";
const MAIL_TURN: Duration = Duration::from_secs(10);
const MAIL_ENGINE_LEASE: Duration = Duration::from_secs(30);

#[derive(Clone, Copy)]
pub struct Options {
    pub host: Ipv4Addr,
    pub api: bool,
    pub worker: bool,
}

pub struct Server {
    app: App,
    api: bool,
    worker: bool,
    tls: Option<Arc<rustls::ServerConfig>>,
    shutdown: Duration,
    http: TcpListener,
    submission: Option<TcpListener>,
    inbound: Option<TcpListener>,
}

impl Server {
    pub async fn bind(app: App, options: Options) -> Result<Self> {
        let Options { host, api, worker } = options;
        let config = app.config.clone();
        let http = if api {
            listen("PORT", host, config.port).await?
        } else {
            let port = setting(&config, "WORKER_PORT")?.unwrap_or(DEFAULT_WORKER_PORT);
            listen("WORKER_PORT", host, port).await?
        };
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
            shutdown: setting(&config, "SHUTDOWN_TIMEOUT_MS")?
                .map_or(DEFAULT_SHUTDOWN, Duration::from_millis),
            api,
            worker,
            http,
            submission: listen_if("SUBMISSION_SMTP_PORT", submission_host, submission_port).await?,
            inbound: listen_if("INBOUND_SMTP_PORT", host, inbound_port).await?,
            tls,
            app,
        })
    }

    pub fn http_address(&self) -> Option<SocketAddr> {
        self.http.local_addr().ok()
    }

    pub fn submission_address(&self) -> Option<SocketAddr> {
        address(&self.submission)
    }

    pub fn inbound_address(&self) -> Option<SocketAddr> {
        address(&self.inbound)
    }

    pub async fn run(self, stop: CancellationToken) -> Result<()> {
        tracing::info!(
            http = self.http_address().map(tracing::field::display),
            submission_smtp = self.submission_address().map(tracing::field::display),
            receiving_smtp = self.inbound_address().map(tracing::field::display),
            api = self.api,
            worker = self.worker,
            "flare-server is running"
        );
        let Self {
            app,
            api,
            worker,
            tls,
            shutdown,
            http,
            submission,
            inbound,
        } = self;
        let mut parts = JoinSet::new();
        let routes = if api {
            router::router(app.clone(), stop.clone())?
        } else {
            router::monitoring(app.clone(), stop.clone())
        };
        let service = routes.into_make_service_with_connect_info::<SocketAddr>();
        let http = http.tap_io(|stream| {
            let _ = stream.set_nodelay(true);
        });
        let stopped = stop.clone().cancelled_owned();
        parts.spawn(async move {
            axum::serve(http, service)
                .with_graceful_shutdown(stopped)
                .await
                .context("the HTTP server failed")
        });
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
                max_recipients: MAX_INBOUND_RECIPIENTS,
                ..smtp_options(&app.config, app.config.receiving_host.clone(), tls)
            };
            let handler = Arc::new(flare_inbox::receive::handler(app.clone()));
            parts.spawn(smtp_server::serve(listener, options, handler, stop.clone()));
        }
        if worker {
            let (app, stop) = (app.clone(), stop.clone());
            let stopped = stop.clone().cancelled_owned();
            parts.spawn(async move {
                if wait_for_mail_turn(&app, &stop).await {
                    let mut work = background_jobs(&app);
                    work.push(mail_turn());
                    jobs::run(app, work, stop).await;
                }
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
        if api {
            let flush = flare_observe::flush_request_logs(&app);
            if tokio::time::timeout(LOG_FLUSH, flush).await.is_err() {
                tracing::warn!("some request logs were not stored before shutdown");
            }
        }
        failure
    }
}

async fn hold_mail_engine(app: &App) -> sqlx::Result<bool> {
    let held = sqlx::query(
        "insert into mail_engine(id, engine, renewed_at) values (1, $1, now())
         on conflict (id) do update set engine = excluded.engine, renewed_at = excluded.renewed_at
         where mail_engine.engine = excluded.engine
            or mail_engine.renewed_at < now() - make_interval(secs => $2)",
    )
    .bind(MAIL_ENGINE)
    .bind(MAIL_ENGINE_LEASE.as_secs_f64())
    .execute(&app.db)
    .await?;
    Ok(held.rows_affected() == 1)
}

async fn wait_for_mail_turn(app: &App, stop: &CancellationToken) -> bool {
    loop {
        match hold_mail_engine(app).await {
            Ok(true) => return true,
            Ok(false) => tracing::warn!(
                "the TypeScript engine is doing email work; set FLARE_MAIL_ENGINE=rust for the Flare worker"
            ),
            Err(error) => tracing::error!(%error, "could not take over email work"),
        }
        tokio::select! {
            () = stop.cancelled() => return false,
            () = tokio::time::sleep(MAIL_TURN) => {}
        }
    }
}

fn mail_turn() -> Job {
    Job::until_stopped("mail-engine", MAIL_TURN, |app, stop| async move {
        if !hold_mail_engine(&app).await? {
            tracing::error!("the TypeScript engine took over email work; stopping");
            stop.cancel();
        }
        Ok(0)
    })
}

pub fn background_jobs(app: &App) -> Vec<Job> {
    [
        flare_delivery::jobs(app),
        flare_sending::jobs(app),
        flare_audience::jobs(app),
        flare_observe::jobs(app),
        flare_automation::jobs(app),
        flare_inbox::jobs(app),
        flare_identity::jobs(app),
        flare_operator::jobs(app),
        flare_notify::jobs(app),
    ]
    .concat()
}

fn setting<T: FromStr>(config: &Config, name: &str) -> Result<Option<T>> {
    match config.env.get(name).filter(|value| !value.is_empty()) {
        Some(value) => value
            .parse()
            .map(Some)
            .map_err(|_| anyhow::anyhow!("{name} is invalid")),
        None => Ok(None),
    }
}

async fn listen(name: &str, host: Ipv4Addr, port: u16) -> Result<TcpListener> {
    TcpListener::bind((host, port))
        .await
        .with_context(|| format!("could not listen on {host}:{port}; set {name} to another port"))
}

async fn listen_if(name: &str, host: Ipv4Addr, port: Option<u16>) -> Result<Option<TcpListener>> {
    match port {
        Some(port) => listen(name, host, port).await.map(Some),
        None => Ok(None),
    }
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
        max_connections_per_ip: MAX_SMTP_CONNECTIONS_PER_IP,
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
