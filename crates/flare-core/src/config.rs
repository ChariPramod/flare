use crate::client;
use anyhow::{Context, Result, bail, ensure};
use ipnet::IpNet;
use std::{collections::HashMap, net::IpAddr, path::PathBuf, str::FromStr};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DeliveryMode {
    Live,
    Capture,
    Redirect,
}

impl DeliveryMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Live => "live",
            Self::Capture => "capture",
            Self::Redirect => "redirect",
        }
    }
}

impl FromStr for DeliveryMode {
    type Err = anyhow::Error;

    fn from_str(value: &str) -> Result<Self> {
        match value {
            "live" => Ok(Self::Live),
            "capture" => Ok(Self::Capture),
            "redirect" => Ok(Self::Redirect),
            other => bail!("unknown delivery mode {other}"),
        }
    }
}

#[derive(Clone, Debug)]
pub enum StorageConfig {
    S3 {
        endpoint: Option<String>,
        region: String,
        bucket: String,
        access_key: String,
        secret_key: String,
    },
    Files(PathBuf),
    Memory,
}

#[derive(Clone, Debug)]
pub struct SmtpUpstream {
    pub host: String,
    pub port: u16,
    pub user: Option<String>,
    pub password: Option<String>,
    pub secure: bool,
    pub delivery_tls_required: bool,
}

#[derive(Clone, Debug)]
pub struct Config {
    pub production: bool,
    pub database_url: String,
    pub database_pool: u32,
    pub port: u16,
    pub jwt_secret: String,
    pub encryption_key: String,
    pub public_api_url: String,
    pub web_origin: String,
    pub storage: StorageConfig,
    pub default_delivery_mode: DeliveryMode,
    pub mail_sandbox: bool,
    pub mail_transports: Option<String>,
    pub smtp: Option<SmtpUpstream>,
    pub helo_name: String,
    pub direct_source_ips: Vec<IpAddr>,
    pub inbound_smtp_port: Option<u16>,
    pub submission_smtp_port: Option<u16>,
    pub smtp_tls_cert: Option<PathBuf>,
    pub smtp_tls_key: Option<PathBuf>,
    pub receiving_host: String,
    pub region: Option<String>,
    pub spf_include: Option<String>,
    pub return_path_prefix: String,
    pub return_path_target: Option<String>,
    pub tracking_url: String,
    pub dns_servers: Vec<String>,
    pub test_domains: Vec<String>,
    pub attachment_max_bytes: usize,
    pub mime_max_bytes: usize,
    pub body_limit_bytes: usize,
    pub rate_limit: u32,
    pub rate_burst: u32,
    pub rate_max: i32,
    pub log_retention_days: i32,
    pub metrics_token: Option<String>,
    pub webhook_allowed_origins: Vec<String>,
    pub operator_user_ids: Vec<uuid::Uuid>,
    pub trust_forwarded_for: bool,
    pub trusted_proxies: Vec<IpNet>,
    pub env: HashMap<String, String>,
}

struct Vars(HashMap<String, String>);

impl Vars {
    fn get(&self, name: &str) -> Option<String> {
        self.0
            .get(name)
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty())
    }

    fn required(&self, name: &str) -> Result<String> {
        self.get(name)
            .with_context(|| format!("{name} is required"))
    }

    fn parsed<T: FromStr>(&self, name: &str, default: T) -> Result<T>
    where
        T::Err: std::fmt::Display,
    {
        match self.get(name) {
            Some(value) => value
                .parse()
                .map_err(|error| anyhow::anyhow!("{name} is invalid: {error}")),
            None => Ok(default),
        }
    }

    fn optional<T: FromStr>(&self, name: &str) -> Result<Option<T>>
    where
        T::Err: std::fmt::Display,
    {
        self.get(name)
            .map(|value| {
                value
                    .parse()
                    .map_err(|error| anyhow::anyhow!("{name} is invalid: {error}"))
            })
            .transpose()
    }

    fn list(&self, name: &str) -> Vec<String> {
        self.get(name)
            .map(|value| {
                value
                    .split(',')
                    .map(|item| item.trim().to_owned())
                    .filter(|item| !item.is_empty())
                    .collect()
            })
            .unwrap_or_default()
    }

    fn flag(&self, name: &str) -> bool {
        matches!(self.get(name).as_deref(), Some("true" | "1"))
    }
}

fn byte_size(value: &str) -> Result<usize> {
    let lower = value.to_ascii_lowercase();
    let (digits, scale) = match lower.strip_suffix("mb") {
        Some(digits) => (digits, 1024 * 1024),
        None => match lower.strip_suffix("kb") {
            Some(digits) => (digits, 1024),
            None => (lower.as_str(), 1),
        },
    };
    Ok(digits.trim().parse::<usize>()? * scale)
}

fn trusted_proxies(names: &[String]) -> Result<Vec<IpNet>> {
    let mut networks = Vec::new();
    for name in names {
        let ranges: &[&str] = match name.as_str() {
            "loopback" => &["127.0.0.0/8", "::1/128"],
            "linklocal" => &["169.254.0.0/16", "fe80::/10"],
            "uniquelocal" => &["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "fc00::/7"],
            other => &[other],
        };
        for range in ranges {
            let network = client::network(range).with_context(|| {
                format!("TRUST_PROXY needs addresses, CIDR ranges, `loopback`, `linklocal` or `uniquelocal`, not {range}")
            })?;
            networks.push(network);
        }
    }
    Ok(networks)
}

impl Config {
    pub fn from_env() -> Result<Self> {
        Self::from_map(std::env::vars().collect())
    }

    pub fn from_map(mut env: HashMap<String, String>) -> Result<Self> {
        env.retain(|_, value| !value.trim().is_empty());
        let vars = Vars(env.clone());
        let production = vars.get("NODE_ENV").as_deref() == Some("production");
        let public_api_url = vars
            .get("PUBLIC_API_URL")
            .unwrap_or_else(|| "http://localhost:4000".into());
        let storage = match (vars.get("FLARE_STORAGE_DIR"), vars.get("S3_ACCESS_KEY")) {
            (Some(dir), _) => StorageConfig::Files(dir.into()),
            (None, Some(access_key)) => StorageConfig::S3 {
                endpoint: vars.get("S3_ENDPOINT"),
                region: vars.get("S3_REGION").unwrap_or_else(|| "us-east-1".into()),
                bucket: vars.get("S3_BUCKET").unwrap_or_else(|| "flare".into()),
                access_key,
                secret_key: vars.required("S3_SECRET_KEY")?,
            },
            (None, None) => bail!("set FLARE_STORAGE_DIR or S3_ACCESS_KEY and S3_SECRET_KEY"),
        };
        let smtp = match vars.get("SMTP_HOST") {
            Some(host) => Some(SmtpUpstream {
                host,
                port: vars.parsed("SMTP_PORT", 1025)?,
                user: vars.get("SMTP_USER"),
                password: vars.get("SMTP_PASSWORD"),
                secure: vars.flag("SMTP_SECURE"),
                delivery_tls_required: vars.flag("SMTP_DELIVERY_TLS_REQUIRED"),
            }),
            None => None,
        };
        let jwt_secret = vars.required("JWT_SECRET")?;
        ensure!(
            jwt_secret.len() >= 32,
            "JWT_SECRET must be at least 32 characters"
        );
        let metrics_token = vars.get("METRICS_TOKEN");
        ensure!(
            metrics_token.as_ref().is_none_or(|token| token.len() >= 32),
            "METRICS_TOKEN must be at least 32 characters"
        );
        let helo_name = vars
            .get("MAIL_HELO_NAME")
            .unwrap_or_else(|| "localhost".into());
        Ok(Self {
            production,
            database_url: vars.required("DATABASE_URL")?,
            database_pool: vars.parsed("DATABASE_POOL", 20)?,
            port: vars.parsed("PORT", 4000)?,
            jwt_secret,
            encryption_key: vars.required("FLARE_ENCRYPTION_KEY")?,
            tracking_url: vars
                .get("TRACKING_URL")
                .unwrap_or_else(|| public_api_url.clone()),
            public_api_url,
            web_origin: vars
                .get("WEB_ORIGIN")
                .unwrap_or_else(|| "http://localhost:3000".into()),
            storage,
            default_delivery_mode: vars.parsed("MAIL_DEFAULT_DELIVERY_MODE", DeliveryMode::Live)?,
            mail_sandbox: vars.flag("MAIL_SANDBOX"),
            mail_transports: vars.get("MAIL_TRANSPORTS"),
            smtp,
            region: region(vars.get("FLARE_REGION"))?,
            receiving_host: vars
                .get("MAIL_RECEIVING_HOST")
                .unwrap_or_else(|| helo_name.clone()),
            helo_name,
            direct_source_ips: vars
                .list("MAIL_DIRECT_SOURCE_IPS")
                .iter()
                .map(|value| value.parse().context("MAIL_DIRECT_SOURCE_IPS is invalid"))
                .collect::<Result<_>>()?,
            inbound_smtp_port: vars.optional("INBOUND_SMTP_PORT")?,
            submission_smtp_port: vars.optional("SUBMISSION_SMTP_PORT")?,
            smtp_tls_cert: vars.get("SMTP_TLS_CERT").map(Into::into),
            smtp_tls_key: vars.get("SMTP_TLS_KEY").map(Into::into),
            spf_include: vars.get("MAIL_SPF_INCLUDE"),
            return_path_prefix: vars
                .get("MAIL_RETURN_PATH_PREFIX")
                .unwrap_or_else(|| "send".into()),
            return_path_target: vars.get("MAIL_RETURN_PATH_TARGET"),
            dns_servers: vars.list("DOMAIN_DNS_SERVERS"),
            test_domains: match vars.list("MAIL_TEST_DOMAINS") {
                domains if domains.is_empty() => {
                    vec!["resend.dev".into(), "flare.test".into()]
                }
                domains => domains,
            },
            attachment_max_bytes: vars.parsed("MAIL_ATTACHMENT_MAX_BYTES", 10 * 1024 * 1024)?,
            mime_max_bytes: vars.parsed("MAIL_MIME_MAX_BYTES", 25 * 1024 * 1024)?,
            body_limit_bytes: byte_size(
                &vars.get("API_BODY_LIMIT").unwrap_or_else(|| "40mb".into()),
            )
            .context("API_BODY_LIMIT is invalid")?,
            rate_limit: vars.parsed("API_RATE_LIMIT", 10)?,
            rate_burst: vars.parsed("API_RATE_BURST", 10)?,
            rate_max: vars.parsed("API_RATE_MAX", 100)?,
            log_retention_days: vars.parsed("LOG_RETENTION_DAYS", 30)?,
            metrics_token,
            webhook_allowed_origins: vars.list("WEBHOOK_ALLOWED_ORIGINS"),
            operator_user_ids: vars
                .list("FLARE_OPERATOR_USER_IDS")
                .iter()
                .map(|value| value.parse().context("FLARE_OPERATOR_USER_IDS is invalid"))
                .collect::<Result<_>>()?,
            trust_forwarded_for: vars.flag("FLARE_FORWARD_CLIENT_IP"),
            trusted_proxies: trusted_proxies(&vars.list("TRUST_PROXY"))?,
            env,
        })
    }
}

pub fn is_region(name: &str) -> bool {
    (1..=64).contains(&name.len())
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
}

fn region(name: Option<String>) -> Result<Option<String>> {
    if let Some(name) = &name {
        ensure!(
            is_region(name),
            "FLARE_REGION is invalid: use letters, digits and dashes, such as eu-london"
        );
    }
    Ok(name)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn minimal() -> HashMap<String, String> {
        [
            ("DATABASE_URL", "postgres://localhost/flare"),
            ("JWT_SECRET", "01234567890123456789012345678901"),
            ("FLARE_ENCRYPTION_KEY", "key"),
            ("FLARE_STORAGE_DIR", "/tmp/flare"),
        ]
        .into_iter()
        .map(|(name, value)| (name.to_owned(), value.to_owned()))
        .collect()
    }

    #[test]
    fn minimal_environment_has_safe_defaults() {
        let config = Config::from_map(minimal()).unwrap();
        assert_eq!(config.default_delivery_mode, DeliveryMode::Live);
        assert_eq!(config.body_limit_bytes, 40 * 1024 * 1024);
        assert!(!config.mail_sandbox);
    }

    #[test]
    fn the_region_is_a_name() {
        let with = |name: &str| {
            let mut vars = minimal();
            vars.insert("FLARE_REGION".into(), name.into());
            Config::from_map(vars)
        };
        assert_eq!(Config::from_map(minimal()).unwrap().region, None);
        assert_eq!(
            with("eu-london").unwrap().region.as_deref(),
            Some("eu-london")
        );
        assert!(with("London, UK").is_err());
    }

    #[test]
    fn blank_settings_count_as_unset() {
        let mut env = minimal();
        env.insert("MAIL_DISPATCH_CONCURRENCY".into(), " ".into());
        env.insert("INBOUND_SMTP_PORT".into(), String::new());
        let config = Config::from_map(env).unwrap();
        assert!(!config.env.contains_key("MAIL_DISPATCH_CONCURRENCY"));
        assert_eq!(config.inbound_smtp_port, None);
    }

    #[test]
    fn short_secrets_and_bad_numbers_are_refused() {
        let mut env = minimal();
        env.insert("JWT_SECRET".into(), "short".into());
        assert!(Config::from_map(env).is_err());
        let mut env = minimal();
        env.insert("API_RATE_LIMIT".into(), "many".into());
        assert!(Config::from_map(env).is_err());
    }
}
