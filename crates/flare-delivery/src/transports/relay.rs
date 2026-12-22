use super::{Envelope, Instance, Report, config::Smtp};
use flare_core::{App, dns::system_ips};
use flare_mail::{
    smtp::{Target, TlsPolicy, Verdict, deliver_until},
    tls::public_roots,
};
use std::time::Duration;

const STEP_TIMEOUT: Duration = Duration::from_secs(30);

pub async fn send(app: &App, instance: &Instance, smtp: &Smtp, envelope: &Envelope<'_>) -> Report {
    let ips = system_ips(&smtp.host).await;
    if ips.is_empty() {
        let reply = format!("The relay {} has no address.", smtp.host);
        return Report::uniform(envelope.to, Verdict::Transient, &reply);
    }
    let credentials = smtp
        .username_env
        .as_deref()
        .zip(smtp.password_env.as_deref())
        .map(|(user, password)| {
            (
                instance.secret(user).to_owned(),
                instance.secret(password).to_owned(),
            )
        });
    let target = Target {
        host: smtp.host.clone(),
        ips,
        port: smtp.port,
        implicit_tls: smtp.secure,
        tls: if envelope.require_tls || credentials.is_some() {
            TlsPolicy::Required
        } else {
            TlsPolicy::Opportunistic
        },
        credentials,
        helo: app.config.helo_name.clone(),
        source_ip: None,
        timeout: STEP_TIMEOUT,
    };
    let exchange = deliver_until(
        &target,
        envelope.from,
        envelope.to,
        envelope.raw,
        public_roots(),
        envelope.stop,
    )
    .await;
    Report::from_exchanges(vec![exchange])
}
