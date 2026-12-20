mod command;
mod connection;
mod data;

use anyhow::ensure;
use async_trait::async_trait;
use bytes::Bytes;
use connection::Connection;
use std::{net::SocketAddr, sync::Arc, time::Duration};
use tokio::{
    io::AsyncWriteExt,
    net::{TcpListener, TcpStream},
    sync::Semaphore,
    task::JoinSet,
    time::{sleep, timeout},
};
use tokio_util::sync::CancellationToken;

const SHUTDOWN_GRACE: Duration = Duration::from_secs(30);
const ACCEPT_PAUSE: Duration = Duration::from_millis(100);
const REFUSAL_PATIENCE: Duration = Duration::from_secs(5);

#[derive(Clone, Debug)]
pub struct Reply {
    pub code: u16,
    pub enhanced_code: &'static str,
    pub text: String,
}

#[derive(Clone, Debug)]
pub struct Session<A> {
    pub peer: SocketAddr,
    pub helo: String,
    pub tls: bool,
    pub account: Option<A>,
}

#[async_trait]
pub trait Handler: Send + Sync + 'static {
    type Account: Clone + Send + Sync + 'static;

    async fn authenticate(&self, user: &str, password: &str) -> Option<Self::Account>;

    async fn recipient(
        &self,
        session: &Session<Self::Account>,
        from: &str,
        to: &str,
    ) -> Result<(), Reply>;

    async fn message(
        &self,
        session: &Session<Self::Account>,
        from: &str,
        to: &[String],
        raw: Bytes,
    ) -> Result<String, Reply>;
}

#[derive(Clone)]
pub struct ServerOptions {
    pub hostname: String,
    pub tls: Option<Arc<rustls::ServerConfig>>,
    pub require_auth: bool,
    pub require_tls_for_auth: bool,
    pub max_message_bytes: usize,
    pub max_recipients: usize,
    pub max_connections: usize,
}

pub async fn serve<H: Handler>(
    listener: TcpListener,
    options: ServerOptions,
    handler: Arc<H>,
    stop: CancellationToken,
) -> anyhow::Result<()> {
    accept(listener, options, handler, stop, false).await
}

pub async fn serve_tls<H: Handler>(
    listener: TcpListener,
    options: ServerOptions,
    handler: Arc<H>,
    stop: CancellationToken,
) -> anyhow::Result<()> {
    ensure!(options.tls.is_some(), "implicit TLS needs a certificate");
    accept(listener, options, handler, stop, true).await
}

async fn accept<H: Handler>(
    listener: TcpListener,
    options: ServerOptions,
    handler: Arc<H>,
    stop: CancellationToken,
    encrypted: bool,
) -> anyhow::Result<()> {
    let slots = Arc::new(Semaphore::new(options.max_connections));
    let options = Arc::new(options);
    let mut connections = JoinSet::new();
    loop {
        let accepted = tokio::select! {
            biased;
            () = stop.cancelled() => break,
            Some(_) = connections.join_next() => continue,
            accepted = listener.accept() => accepted,
        };
        let (stream, peer) = match accepted {
            Ok(accepted) => accepted,
            Err(error) => {
                tracing::warn!(%error, "could not accept an SMTP connection");
                sleep(ACCEPT_PAUSE).await;
                continue;
            }
        };
        let Ok(slot) = slots.clone().try_acquire_owned() else {
            if !encrypted {
                connections.spawn(turn_away(stream));
            }
            continue;
        };
        let _ = stream.set_nodelay(true);
        let connection = Connection::new(
            Box::new(stream),
            peer,
            options.clone(),
            handler.clone(),
            stop.clone(),
        );
        connections.spawn(async move {
            connection.run(encrypted).await;
            drop(slot);
        });
    }
    let drained = timeout(SHUTDOWN_GRACE, async {
        while connections.join_next().await.is_some() {}
    });
    if drained.await.is_err() {
        tracing::warn!("SMTP connections were cut off at shutdown");
    }
    Ok(())
}

async fn turn_away(mut stream: TcpStream) {
    let reply = b"421 4.3.2 Too many connections, try again later.\r\n";
    let _ = timeout(REFUSAL_PATIENCE, stream.write_all(reply)).await;
}
