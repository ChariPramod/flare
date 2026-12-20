use super::{Envelope, Report, config};
use flare_core::App;
use flare_mail::{
    address::domain_of,
    mta_sts::PolicyCache,
    mx,
    smtp::{TlsPolicy, Verdict},
    tls::public_roots,
};
use std::{
    net::{IpAddr, UdpSocket},
    time::Duration,
};

const STEP_TIMEOUT: Duration = Duration::from_secs(60);
const SMTP_PORT: u16 = 25;

fn is_local(ip: IpAddr) -> bool {
    UdpSocket::bind((ip, 0)).is_ok()
}

pub async fn send(
    app: &App,
    direct: &config::Direct,
    policies: &dyn PolicyCache,
    envelope: &Envelope<'_>,
) -> Report {
    let Some(domain) = envelope.to.first().map(|address| domain_of(address)) else {
        return Report::uniform(envelope.to, Verdict::Permanent, "There is no recipient.");
    };
    let setting = |name: &str| app.config.env.get(name).map(String::as_str);
    let client = mx::Direct {
        dns: app.dns.as_ref(),
        http: &app.http,
        policies,
        roots: public_roots(),
        helo: direct.helo_name.clone(),
        source_ip: direct.source_ips.iter().copied().find(|ip| is_local(*ip)),
        tls: if envelope.require_tls {
            TlsPolicy::Required
        } else {
            TlsPolicy::Opportunistic
        },
        timeout: STEP_TIMEOUT,
        port: setting("MAIL_DIRECT_PORT")
            .and_then(|port| port.parse().ok())
            .unwrap_or(SMTP_PORT),
        allow_private_ips: !app.config.production
            && setting("MAIL_DIRECT_ALLOW_PRIVATE_IPS") == Some("true"),
    };
    Report::from_exchanges(
        client
            .deliver_until(
                domain,
                envelope.from,
                envelope.to,
                envelope.raw,
                envelope.stop,
            )
            .await,
    )
}
