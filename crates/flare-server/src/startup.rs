use anyhow::{Context, Result};
use flare_core::config::Config;
use std::io::IsTerminal;
use tokio::signal::unix::{SignalKind, signal};
use tokio_util::sync::CancellationToken;
use tracing_subscriber::EnvFilter;

const RETIRED: &[&str] = &[
    "FLARE_DASHBOARD_INBOX_WS",
    "FLARE_MAIL_ENGINE",
    "FLARE_NOTIFY_ENGINE",
    "FLARE_UPSTREAM_URL",
    "LOG_LEVEL",
    "OTEL_EXPORTER_OTLP_ENDPOINT",
    "POSTAL_API_KEY",
    "POSTAL_API_URL",
    "REDIS_URL",
    "SES_CONFIGURATION_SET",
    "SMTP_RELAY_PORT",
    "STORE_ENCRYPTION_KEY",
    "TRANSPORT",
    "TRANSPORT_PRIORITY",
];
const RETIRED_PREFIX: &str = "NOVU_";

pub fn retired_settings(config: &Config) -> Vec<&str> {
    let named_by_a_transport = |name: &str| {
        config
            .mail_transports
            .as_ref()
            .is_some_and(|transports| transports.contains(&format!("\"{name}\"")))
    };
    let mut names: Vec<&str> = config
        .env
        .keys()
        .map(String::as_str)
        .filter(|name| RETIRED.contains(name) || name.starts_with(RETIRED_PREFIX))
        .filter(|name| !named_by_a_transport(name))
        .collect();
    names.sort_unstable();
    names
}

pub fn install_crypto() {
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
}

pub fn init_logs(json: bool) {
    let filter = EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| EnvFilter::new("info,sqlx=warn,hyper=warn"));
    let logs = tracing_subscriber::fmt()
        .with_env_filter(filter)
        .with_writer(std::io::stderr)
        .with_ansi(std::io::stderr().is_terminal());
    let _ = if json {
        logs.json().flatten_event(true).try_init()
    } else {
        logs.with_target(false).try_init()
    };
}

pub fn stop_on_signals() -> Result<CancellationToken> {
    let stop = CancellationToken::new();
    let mut terminate = signal(SignalKind::terminate())?;
    let mut interrupt = signal(SignalKind::interrupt())?;
    let trigger = stop.clone();
    tokio::spawn(async move {
        tokio::select! {
            _ = terminate.recv() => {}
            _ = interrupt.recv() => {}
        }
        trigger.cancel();
        tokio::select! {
            _ = terminate.recv() => {}
            _ = interrupt.recv() => {}
        }
        std::process::exit(130);
    });
    Ok(stop)
}

pub fn database_url() -> Result<String> {
    std::env::var("DATABASE_URL")
        .ok()
        .filter(|url| !url.is_empty())
        .context("DATABASE_URL is required")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn retired(settings: &[(&str, &str)]) -> Vec<String> {
        let env = [
            ("DATABASE_URL", "postgres://localhost/flare"),
            ("JWT_SECRET", "01234567890123456789012345678901"),
            ("FLARE_ENCRYPTION_KEY", "key"),
            ("FLARE_STORAGE_DIR", "/tmp/flare"),
        ];
        let env = env.iter().chain(settings);
        let config = Config::from_map(
            env.map(|(name, value)| ((*name).to_owned(), (*value).to_owned()))
                .collect(),
        )
        .unwrap();
        let names = retired_settings(&config);
        names.into_iter().map(str::to_owned).collect()
    }

    #[test]
    fn settings_of_the_old_services_are_named_and_ignored() {
        assert!(retired(&[("API_RATE_LIMIT", "10")]).is_empty());
        let old = [
            ("REDIS_URL", "redis://redis:6379/0"),
            ("NOVU_API_URL", "http://engine:3000"),
            ("FLARE_UPSTREAM_URL", "not a url"),
            ("FLARE_MAIL_ENGINE", "typescript"),
            ("TRANSPORT_PRIORITY", " "),
        ];
        assert_eq!(
            retired(&old),
            [
                "FLARE_MAIL_ENGINE",
                "FLARE_UPSTREAM_URL",
                "NOVU_API_URL",
                "REDIS_URL"
            ]
        );
    }

    #[test]
    fn a_name_that_a_transport_refers_to_is_still_in_use() {
        let transports = r#"[{"id": "main", "api_key_env": "POSTAL_API_KEY"}]"#;
        let settings = [
            ("POSTAL_API_KEY", "key"),
            ("POSTAL_API_URL", "http://postal:5000"),
            ("MAIL_TRANSPORTS", transports),
        ];
        assert_eq!(retired(&settings), ["POSTAL_API_URL"]);
    }
}
