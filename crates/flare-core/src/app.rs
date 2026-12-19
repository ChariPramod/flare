use crate::{
    auth::Tenant,
    config::Config,
    crypto::Cipher,
    db::{self, Tx},
    dns::{Dns, HickoryDns},
    http::SafeHttp,
    limiter::Limiter,
    store::Store,
};
use anyhow::Result;
use sqlx::PgPool;
use std::sync::Arc;
use tokio::sync::Notify;

#[derive(Clone)]
pub struct App {
    pub config: Arc<Config>,
    pub db: PgPool,
    pub store: Store,
    pub cipher: Cipher,
    pub dns: Arc<dyn Dns>,
    pub http: SafeHttp,
    pub limiter: Arc<Limiter>,
    pub mail_ready: Arc<Notify>,
    pub events_ready: Arc<Notify>,
}

impl App {
    pub async fn connect(config: Config) -> Result<Self> {
        let db = db::connect(&config.database_url, config.database_pool).await?;
        let dns = Arc::new(HickoryDns::new(&config.dns_servers)?);
        Self::assemble(config, db, dns)
    }

    pub fn assemble(config: Config, db: PgPool, dns: Arc<dyn Dns>) -> Result<Self> {
        Ok(Self {
            store: Store::new(&config.storage)?,
            cipher: Cipher::from_base64(&config.encryption_key)?,
            http: SafeHttp::new(dns.clone(), config.webhook_allowed_origins.clone()),
            config: Arc::new(config),
            db,
            dns,
            limiter: Arc::default(),
            mail_ready: Arc::default(),
            events_ready: Arc::default(),
        })
    }

    pub async fn tenant(&self, tenant: Tenant) -> sqlx::Result<Tx> {
        db::begin_tenant(&self.db, tenant).await
    }
}
