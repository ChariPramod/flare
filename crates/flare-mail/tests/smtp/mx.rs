use crate::support::*;
use chrono::{Duration as Days, Utc};
use flare_core::{dns::FakeDns, http::SafeHttp};
use flare_mail::{
    mta_sts::{CachedPolicy, MemoryCache, Mode, Policy, PolicyCache},
    mx::Direct,
    smtp::{Exchange, TlsPolicy, Verdict},
    smtp_server::ServerOptions,
    tls::public_roots,
};
use rustls::RootCertStore;
use std::{sync::Arc, time::Duration};

const DOMAIN: &str = "example.test";

struct World {
    dns: Arc<FakeDns>,
    http: SafeHttp,
    cache: MemoryCache,
    roots: Arc<RootCertStore>,
    port: u16,
    allow_private_ips: bool,
}

impl World {
    fn new(port: u16) -> Self {
        let dns = Arc::new(FakeDns::default());
        Self {
            http: SafeHttp::new(dns.clone(), vec![]),
            dns,
            cache: MemoryCache::default(),
            roots: public_roots(),
            port,
            allow_private_ips: true,
        }
    }

    async fn deliver(&self) -> Vec<Exchange> {
        Direct {
            dns: &*self.dns,
            http: &self.http,
            policies: &self.cache,
            roots: self.roots.clone(),
            helo: "sender.example.test".into(),
            source_ip: None,
            tls: TlsPolicy::Opportunistic,
            timeout: Duration::from_secs(5),
            port: self.port,
            allow_private_ips: self.allow_private_ips,
        }
        .deliver(DOMAIN, "a@example.org", &people(&["b"]), b"Hi\r\n")
        .await
    }

    async fn enforce(&self, mx: &str) {
        self.dns
            .set_txt("_mta-sts.example.test", &["v=STSv1; id=1"]);
        let entry = CachedPolicy {
            id: "1".into(),
            policy: Some(Policy {
                mode: Mode::Enforce,
                mx: vec![mx.into()],
                max_age: 86_400,
            }),
            expires_at: Utc::now() + Days::days(1),
            retry_at: None,
        };
        self.cache.put(DOMAIN, entry).await;
    }
}

fn hosts(exchanges: &[Exchange]) -> Vec<&str> {
    exchanges
        .iter()
        .filter_map(|exchange| exchange.host.as_deref())
        .collect()
}

#[tokio::test]
async fn hosts_are_tried_in_order_until_one_takes_the_message() {
    let port = fake(|attempt, mut peer| async move {
        if attempt == 0 {
            return peer.say("421 4.3.2 busy\r\n").await;
        }
        peer.say("220 fake\r\n").await;
        peer.answer(&[
            ("EHLO", "250 fake\r\n"),
            ("MAIL", "250 ok\r\n"),
            ("RCPT", "450 4.2.0 greylisted\r\n"),
        ])
        .await;
    })
    .await;
    let world = World::new(port);
    world.dns.set_mx(
        DOMAIN,
        &[
            (30, "never.example.test"),
            (20, "good.example.test"),
            (10, "busy.example.test"),
            (5, "gone.example.test"),
        ],
    );
    for host in ["never", "good", "busy"] {
        world.dns.set_ips(&format!("{host}.example.test"), &[LOCAL]);
    }
    let exchanges = world.deliver().await;
    assert_eq!(
        hosts(&exchanges),
        [
            "gone.example.test",
            "busy.example.test",
            "good.example.test"
        ]
    );
    assert_eq!(step_names(&exchanges[0]), ["mx_lookup"]);
    assert_eq!(exchanges[1].recipients[0].code, Some(421));
    assert_eq!(exchanges[2].recipients[0].code, Some(450));
    assert!(
        exchanges
            .iter()
            .all(|exchange| exchange.destination == DOMAIN)
    );
}

#[tokio::test]
async fn a_permanent_greeting_stops_the_search() {
    let port = fake(|_, mut peer| async move { peer.say("554 5.7.1 blocked\r\n").await }).await;
    let world = World::new(port);
    world
        .dns
        .set_mx(DOMAIN, &[(1, "a.example.test"), (2, "b.example.test")]);
    for host in ["a.example.test", "b.example.test"] {
        world.dns.set_ips(host, &[LOCAL]);
    }
    let exchanges = world.deliver().await;
    assert_eq!(exchanges.len(), 1);
    assert_eq!(verdicts(&exchanges[0]), [Verdict::Permanent]);
}

#[tokio::test]
async fn domains_without_mx_use_their_address_and_null_mx_refuses() {
    let server = start(options()).await;
    let world = World::new(server.address.port());
    let nowhere = world.deliver().await;
    assert_eq!(verdicts(&nowhere[0]), [Verdict::Permanent]);
    assert_eq!(
        nowhere[0].recipients[0].enhanced_code.as_deref(),
        Some("5.1.2")
    );
    world.dns.set_ips(DOMAIN, &[LOCAL]);
    let implicit = world.deliver().await;
    assert_eq!(hosts(&implicit), [DOMAIN]);
    assert_eq!(verdicts(&implicit[0]), [Verdict::Accepted]);
    world.dns.set_mx(DOMAIN, &[(0, ".")]);
    let null = world.deliver().await;
    assert_eq!(verdicts(&null[0]), [Verdict::Permanent]);
    assert_eq!(
        null[0].recipients[0].enhanced_code.as_deref(),
        Some("5.1.10")
    );
    assert_eq!(server.messages().len(), 1);
}

#[tokio::test]
async fn private_addresses_are_never_contacted_by_default() {
    let server = start(options()).await;
    let world = World {
        allow_private_ips: false,
        ..World::new(server.address.port())
    };
    world.dns.set_mx(DOMAIN, &[(1, "inside.example.test")]);
    world.dns.set_ips(
        "inside.example.test",
        &[
            LOCAL,
            "169.254.169.254".parse().unwrap(),
            "::1".parse().unwrap(),
        ],
    );
    let exchanges = world.deliver().await;
    assert!(
        exchanges[0].recipients[0]
            .reply
            .contains("no public address")
    );
    assert_eq!(step_names(&exchanges[0]), ["mx_lookup"]);
    assert!(server.messages().is_empty());
}

#[tokio::test]
async fn an_enforced_policy_limits_hosts_and_requires_a_valid_certificate() {
    let certificate = certificate("mx.example.test");
    let server = start(ServerOptions {
        tls: Some(certificate.config),
        ..options()
    })
    .await;
    let mut world = World::new(server.address.port());
    world
        .dns
        .set_mx(DOMAIN, &[(1, "rogue.example.org"), (2, "mx.example.test")]);
    for host in ["rogue.example.org", "mx.example.test"] {
        world.dns.set_ips(host, &[LOCAL]);
    }
    world.enforce("*.example.test").await;
    let untrusted = world.deliver().await;
    assert!(untrusted[0].recipients[0].reply.contains("MTA-STS"));
    assert_eq!(verdicts(&untrusted[1]), [Verdict::Transient]);
    assert!(server.messages().is_empty());
    world.roots = certificate.roots;
    let trusted = world.deliver().await;
    assert_eq!(hosts(&trusted), ["rogue.example.org", "mx.example.test"]);
    assert_eq!(verdicts(&trusted[1]), [Verdict::Accepted]);
    assert!(server.messages()[0].tls);
}
