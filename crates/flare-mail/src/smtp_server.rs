use async_trait::async_trait;
use bytes::Bytes;
use std::{net::SocketAddr, sync::Arc};
use tokio::net::TcpListener;
use tokio_util::sync::CancellationToken;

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
    _listener: TcpListener,
    _options: ServerOptions,
    _handler: Arc<H>,
    stop: CancellationToken,
) -> anyhow::Result<()> {
    stop.cancelled().await;
    Ok(())
}
