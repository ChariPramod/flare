use anyhow::{Context, Result, ensure};
use chrono::Utc;
use flare_core::{App, config::SmtpUpstream};
use flare_delivery::transports::{Client, Envelope, Instance, Settings, Transports};
use flare_mail::{
    address::Mailbox,
    mime::{Message, build},
    smtp::{RecipientResult, Target, TlsPolicy, Verdict, deliver},
};
use std::{collections::BTreeMap, net::IpAddr, sync::Arc, time::Duration};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

const TIMEOUT: Duration = Duration::from_secs(30);

pub struct AccountEmail<'a> {
    pub id: Uuid,
    pub to: &'a str,
    pub subject: String,
    pub lines: &'a [&'a str],
}

pub async fn send(app: &App, email: &AccountEmail<'_>) -> bool {
    match deliver_email(app, email).await {
        Ok(accepted) => accepted,
        Err(error) => {
            tracing::error!(email_id = %email.id, error = %format!("{error:#}"), "account email was not sent");
            false
        }
    }
}

pub fn message(from: &Mailbox, email: &AccountEmail<'_>) -> Result<Vec<u8>> {
    let text = format!("{}\r\n", email.lines.join("\r\n"));
    build(&Message {
        message_id: &format!("{}@{}", email.id, from.domain()),
        date: Utc::now(),
        from,
        to: &[Mailbox::parse(email.to)?],
        cc: &[],
        reply_to: &[],
        subject: &email.subject,
        html: None,
        text: Some(&text),
        headers: &BTreeMap::from([("Auto-Submitted".to_owned(), "auto-generated".to_owned())]),
        files: &[],
    })
}

async fn deliver_email(app: &App, email: &AccountEmail<'_>) -> Result<bool> {
    let Some(from) = app.config.env.get("FLARE_ACCOUNT_EMAIL_FROM") else {
        return Ok(false);
    };
    let from = Mailbox::parse(from).context("FLARE_ACCOUNT_EMAIL_FROM is invalid")?;
    let raw = message(&from, email)?;
    let to = [email.to.to_owned()];
    let recipients = if app.config.mail_transports.is_some() {
        let transports = Transports::from_config(&app.config)?;
        let Some(instance) = first_relay(&transports) else {
            return Ok(false);
        };
        let envelope = Envelope {
            from: &from.address,
            to: &to,
            raw: &raw,
            require_tls: false,
            stop: &CancellationToken::new(),
        };
        Client::new()?
            .send(app, instance, &envelope)
            .await
            .recipients
    } else {
        match &app.config.smtp {
            Some(smtp) => relay(app, smtp, &from.address, &to, &raw).await?,
            None => return Ok(false),
        }
    };
    Ok(recipients
        .iter()
        .any(|recipient| recipient.verdict == Verdict::Accepted))
}

fn first_relay(transports: &Transports) -> Option<&Arc<Instance>> {
    transports
        .ids()
        .iter()
        .filter_map(|id| transports.find(id))
        .find(|instance| !matches!(instance.settings, Settings::Direct(_)))
}

async fn relay(
    app: &App,
    smtp: &SmtpUpstream,
    from: &str,
    to: &[String],
    raw: &[u8],
) -> Result<Vec<RecipientResult>> {
    let ips = match smtp.host.parse::<IpAddr>() {
        Ok(ip) => vec![ip],
        Err(_) => app.dns.ips(&smtp.host).await.unwrap_or_default(),
    };
    ensure!(!ips.is_empty(), "SMTP_HOST has no address");
    let credentials = smtp.user.clone().zip(smtp.password.clone());
    let target = Target {
        host: smtp.host.clone(),
        ips,
        port: smtp.port,
        implicit_tls: smtp.secure,
        tls: match credentials {
            Some(_) => TlsPolicy::Required,
            None => TlsPolicy::Opportunistic,
        },
        credentials,
        helo: app.config.helo_name.clone(),
        source_ip: None,
        timeout: TIMEOUT,
    };
    Ok(deliver(&target, from, to, raw).await.recipients)
}
